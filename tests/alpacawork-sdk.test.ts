import { writeFixtureAgentConfig } from './helpers/model-rules-fixture.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { automationProgramViewResultSchema } from '@alpacawork/contract/automation-program';
import { automationHookResultSchema, automationInputResultSchema, automationSignalResultSchema } from '@alpacawork/contract/automation';
import { AUTOMATION_HOOK_STATUS } from '@alpacawork/contract/automation-hook';
import { runAutomationBundle } from '@alpacawork/backend/test-dist/automations/bundle-process.js';
import type { BundleLaunch } from '@alpacawork/backend/test-dist/automations/bundle-ipc.js';
import { createBundleAutomation, prepareAutomationVersion, updateBundleReview }
  from '@alpacawork/backend/test-dist/automations/bundle-store.js';
import { pruneBundleHistory } from '@alpacawork/backend/test-dist/automations/bundle-runs.js';
import { issueRunCredential } from '@alpacawork/backend/test-dist/control/credentials.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { startServerWithoutPolling } from './helpers/start-server-without-polling.ts';
import { ControlStore } from '@alpacawork/db';
import { RunStore } from '@alpacawork/runs';
import { AlpacaworkClient, AlpacaworkError, sendHook }
  from '../packages/alpacawork-sdk/src/index.ts';
import { resolveCallerAuth, transportTiming } from '../packages/alpacawork-sdk/src/transport.ts';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { commandFetch } from './helpers/command-fetch.ts';
import { taskFlow } from './task-flow.fixture.ts';

// Retry and poll waits only slow the suite down; the retry count and request bytes stay the same.
transportTiming.retryDelaysMs = [0, 0];
transportTiming.waitPollMs = [10, 10, 10];

// Tests target synthetic test workspaces and fake HTTP servers; clear inherited agent marks for a deterministic baseline.
for (const key of ['ALPACAWORK_RUN', 'ALPACAWORK_RUN_TOKEN', 'ALPACAWORK_PROGRAM_TOKEN', 'ALPACAWORK_PROGRAM_RESTORE_ID']) {
  delete process.env[key];
}

const human = { kind: 'human' } as const;
const root = process.cwd();

function draftAt(rootPath: string, project: string, name: string, source: string) {
  const files = [{ path: 'main.ts', source }];
  const store = new ControlStore(rootPath);
  try {
    return store.write(db => {
      const at = new Date().toISOString();
      const { automation } = createBundleAutomation(db, project, name, prepareAutomationVersion(rootPath, files), human, at, 'Synthetic setup');
      updateBundleReview(db, automation, automation.latest,
        { state: 'ok', findings: [], summary: '', reasonKind: null, model: null, at, acknowledged: null });
      return automation;
    });
  } finally { store.close(); }
}

async function realServer(t: TestContext, options: { configureAgents?: boolean; disablePolling?: boolean } = {}) {
  const cleanups: (() => void)[] = [];
  const f = await taskFlow({ after: clean => { cleanups.push(clean); } });
  if (options.configureAgents) {
    writeFixtureAgentConfig(join(f.root, 'config.yaml'), {
      agents: {
        claude: fixtureAgentSetting('claude'),
        codex: fixtureAgentSetting('codex'),
        fake: fixtureAgentSetting('codex'),
},
    }, { tasks: [{ agent: 'claude', values: { model: 'sonnet', effort: 'high' } }] }, undefined, { mode: 0o600 });
  }
  // Materialized automation bundles are read-only while they run; restore the directory mode before cleanup.
  t.after(() => {
    for (const entry of readdirSync(f.root, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) { try { chmodSync(join(entry.parentPath, entry.name), 0o700); } catch { /* removed already */ } }
    }
    for (const clean of cleanups.reverse()) clean();
  });
  const server = options.disablePolling
    ? await startServerWithoutPolling(f.root, 0, { hostSource: { supported: false, platform: 'test' } })
    : await startServer(f.root, 0, { hostSource: { supported: false, platform: 'test' } });
  const edit = async (command: string, input: Record<string, unknown>) => {
    const response = await commandFetch(new URL('/api/commands/automation/' + command, server.url), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return { automation: automationProgramViewResultSchema.parse(JSON.parse(text)).automation };
  };
  const view = async (id: string) => automationProgramViewResultSchema.parse(
    await (await fetch(new URL(`/api/commands/automation/get?automation=${id}`, server.url))).json()).automation;
  return { f, server, edit, view };
}

async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (Date.now() > deadline) assert.fail('Timed out waiting for ' + what + ': ' + JSON.stringify(value));
    await delay(50);
  }
}

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const key of Object.keys(vars)) saved.set(key, process.env[key]);
  try {
    for (const [key, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('automations, hooks, and coordinator context work against a real server', { timeout: 60_000 }, async t => {
  const { f, server, edit, view } = await realServer(t);
  const files = `export const config = { on: { event: 'signal' }, limits: { perDay: 10 } };
/** Review a delivery. */
export function run() { return { summary: 'Delivery reviewed' }; }`;
  const draft = draftAt(f.root, f.project, 'SDK deliveries', files);
  const client = new AlpacaworkClient({ server: server.url });
  const current = await view(draft.id);
  const enabled = await edit('enable', { automation: draft.id, expectedHash: current.hash, acknowledgeReview: true, reason: 'Synthetic enable' });
  const hook = await edit('hook/new', { automation: draft.id, expectedHash: enabled.automation.hash });
  const hookUrl = automationHookResultSchema.parse(await (await fetch(
    new URL(`/api/automations/${hook.automation.id}/hook`, server.url))).json()).url;
  try {
    const list = await client.automations.list({ projectId: f.project });
    assert.equal(list.automations.find(item => item.id === draft.id)?.enabled, true);
    const got = await client.automations.get({ automationId: draft.id });
    assert.equal(got.automation.id, draft.id);
    assert.equal(got.automation.latest.facts.limits.perDay, 10);

    const first = await client.automations.signal({ automationId: draft.id, key: 'sdk-1', data: { status: 'failed' } });
    assert.equal(first.automation.id, draft.id);
    assert.equal(first.duplicate, false);
    assert.equal(typeof first.receipt.runNumber, 'number');
    const replay = await client.automations.signal({ automationId: draft.id, key: 'sdk-1', data: { status: 'failed' } });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.receipt.runNumber, first.receipt.runNumber);

    const waited = await client.automations.runs.wait(
      { automationId: draft.id, runNumber: first.receipt.runNumber }, { timeoutMs: 15_000 });
    assert.deepEqual(Object.keys(waited), ['run']);
    assert.equal(waited.run.number, first.receipt.runNumber);
    assert.equal(waited.run.finishedAt !== null, true);
    const rows = await client.automations.runs.list({ automationId: draft.id });
    const row = rows.runs.find(item => item.number === first.receipt.runNumber)!;
    assert.equal(row.event.ref, first.receipt.id);
    const detail = await client.automations.runs.get({ automationId: draft.id, runNumber: row.number });
    assert.equal(detail.run.state, 'done');
    assert.equal(detail.event?.kind, 'signal');

    const delivered = await sendHook({ url: hookUrl, key: 'hook-1', data: { status: 'failed' } });
    assert.equal(delivered.automationEnabled, true);
    if (delivered.automationEnabled) {
      assert.equal(delivered.result.duplicate, false);
      assert.equal(typeof delivered.result.receipt.runNumber, 'number');
    }
    const resent = await sendHook({ url: hookUrl, key: 'hook-1', data: { status: 'failed' } });
    assert.equal(resent.automationEnabled, true);
    if (resent.automationEnabled && delivered.automationEnabled) {
      assert.equal(resent.result.duplicate, true);
      assert.equal(resent.result.receipt.runNumber, delivered.result.receipt.runNumber);
    }
    await edit('disable', { automation: draft.id, reason: 'Synthetic disable' });
    assert.deepEqual(await sendHook({ url: hookUrl, key: 'hook-2', data: {} }), { automationEnabled: false, result: null });

    assert.deepEqual(await client.coordinator.getContext(), { memo: null, messages: [], truncated: false });
    const store = new ControlStore(f.root);
    const memoAt = '2026-12-15T02:00:00.000Z';
    const messageAt = '2026-12-15T02:05:00.000Z';
    try {
      store.write(db => {
        const existing = db.prepare('SELECT id FROM coordinator_conversations WHERE cleared_at IS NULL').get();
        const conversationId = existing ? String(existing.id) : randomUUID();
        if (existing) {
          db.prepare('UPDATE coordinator_conversations SET memo_text=?,memo_updated_at=?,memo_through_turn_no=? WHERE id=?')
            .run('Current focus', memoAt, 0, conversationId);
        } else {
          db.prepare('INSERT INTO coordinator_conversations(id,started_at,memo_text,memo_updated_at,memo_through_turn_no) VALUES (?,?,?,?,?)')
            .run(conversationId, memoAt, 'Current focus', memoAt, 0);
        }
        db.prepare(`INSERT INTO requests(id,task_id,placement_id,conversation_id,head_run_id,mode,purpose,author,body,delivery_state,submitted_at,coordinator_turn_no)
          VALUES (?,NULL,NULL,?,NULL,'new','instruction',?,'Check the queue','queued',?,1)`)
          .run(randomUUID(), conversationId, JSON.stringify({ kind: 'human' }), messageAt);
      });
    } finally { store.close(); }
    assert.deepEqual(await client.coordinator.getContext(), {
      memo: { text: 'Current focus', updatedAt: memoAt },
      messages: [{ at: messageAt, text: 'Check the queue' }],
      truncated: false,
    });
    // Claude Code and Codex session env vars are ignored by the SDK (still acts as human).
    await withEnv({ CLAUDE_CODE_SESSION_ID: 'outside-claude', CODEX_THREAD_ID: 'outside-codex' }, async () => {
      const ctx = await client.coordinator.getContext();
      assert.equal(ctx.memo?.text, 'Current focus');
    });
    // Program credential calling routes outside automation/operate is refused with forbidden.
    await withEnv({ ALPACAWORK_PROGRAM_TOKEN: 'a'.repeat(64), ALPACAWORK_PROGRAM_RESTORE_ID: 'initial' }, async () => {
      await assert.rejects(client.automations.list(),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'forbidden' && error.operation === 'automations.list');
      await assert.rejects(client.tasks.answer({ questionId: 'Q1', answer: 'Yes' }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'forbidden' && error.operation === 'tasks.answer');
    });
  } finally {
    await server.close();
  }
});

test('folded skipped runs keep their receipt number and resolve to the folded-into run', { timeout: 60_000 }, async t => {
  const { f, server, edit, view } = await realServer(t);
  const files = `export const config = { on: { event: 'signal' }, limits: { perDay: 20 } };
/** Skip this delivery. */
export function condition() { return { run: false, reason: 'intentionally skipped' }; }
/** Never reached. */
export function run() { return { summary: 'unused' }; }`;
  const draft = draftAt(f.root, f.project, 'SDK folded skips', files);
  const client = new AlpacaworkClient({ server: server.url });
  const current = await view(draft.id);
  await edit('enable', { automation: draft.id, expectedHash: current.hash, acknowledgeReview: true, reason: 'Synthetic enable' });
  try {
    const first = await client.automations.signal({ automationId: draft.id, key: 'fold-1', data: { n: 1 } });
    assert.equal(first.receipt.runNumber, 1);
    const waitedFirst = await client.automations.runs.wait(
      { automationId: draft.id, runNumber: first.receipt.runNumber }, { timeoutMs: 15_000 });
    assert.equal(waitedFirst.run.number, 1);
    assert.equal(waitedFirst.run.state, 'skipped');
    assert.equal(waitedFirst.run.reasonKind, 'condition_rejected');
    assert.equal(waitedFirst.run.count, 1);

    const second = await client.automations.signal({ automationId: draft.id, key: 'fold-2', data: { n: 2 } });
    assert.equal(second.receipt.runNumber, 2);
    const waitedSecond = await client.automations.runs.wait(
      { automationId: draft.id, runNumber: second.receipt.runNumber }, { timeoutMs: 15_000 });
    assert.equal(waitedSecond.run.number, first.receipt.runNumber);
    assert.equal(waitedSecond.run.state, 'skipped');
    assert.equal(waitedSecond.run.count, 2);
    const got = await client.automations.runs.get({ automationId: draft.id, runNumber: second.receipt.runNumber });
    assert.equal(got.run.number, first.receipt.runNumber);
    assert.equal(got.run.count, 2);
    const resent = await client.automations.signal({ automationId: draft.id, key: 'fold-2', data: { n: 2 } });
    assert.equal(resent.duplicate, true);
    assert.equal(resent.receipt.runNumber, second.receipt.runNumber);
  } finally {
    await server.close();
  }
  const store = new ControlStore(f.root);
  try {
    store.write(db => pruneBundleHistory(db, new Date(Date.now() + 40 * 86_400_000)));
    assert.equal(Number(store.connection.prepare('SELECT count(*) AS n FROM automation_run_folds').get()!.n), 0);
  } finally { store.close(); }
});

test('tasks.*, runs.get, opId deduplication, external data input, and Run credentials work against a real server',
  { timeout: 60_000 }, async t => {
    const { f, server } = await realServer(t, { configureAgents: true, disablePolling: true });
    const client = new AlpacaworkClient({ server: server.url });
    try {
      // 1. Atomic rollback when createAndRequest fails AI resolution: no task left behind.
      await assert.rejects(
        client.tasks.createAndRequest({
          projectId: f.project,
          title: 'Should roll back',
          instruction: 'Never starts',
          ai: { agent: 'nonexistent' },
        }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'invalid' && error.operation === 'tasks.createAndRequest',
      );
      const afterRollback = await client.tasks.list({ projectId: f.project, title: 'Should roll back' });
      assert.equal(afterRollback.tasks.length, 0);

      // 2. createAndRequest with explicit opId is deduplicated on replay; different input conflicts.
      const opId = `sdk-car-${randomUUID()}`;
      const carInput = {
        projectId: f.project,
        title: 'External SDK task',
        instruction: 'Inspect failing test',
        data: { test: 'retry.spec.ts' },
        ai: { agent: 'claude', model: 'sonnet', effort: 'high' },
      };
      const firstCar = await client.tasks.createAndRequest(carInput, { opId });
      assert.equal(firstCar.preview, false);
      assert.match(firstCar.taskId, /^T[1-9][0-9]*$/);
      assert.match(firstCar.runId, /^R[1-9][0-9]*$/);

      const replayedCar = await client.tasks.createAndRequest(carInput, { opId });
      assert.deepEqual(replayedCar, firstCar);

      const listedByTitle = await client.tasks.list({ projectId: f.project, title: 'External SDK task' });
      assert.equal(listedByTitle.tasks.length, 1);

      await assert.rejects(
        client.tasks.createAndRequest({ ...carInput, title: 'Different title' }, { opId }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'conflict' && error.opId === opId,
      );

      // 3. Per-request data saved from external SDK is readable via automation/input (automation: null, run: null),
      // both by omitting --request and by passing the UUID embedded in the Run prompt even when opId is non-UUID.
      const promptResponse = await fetch(new URL(`/api/commands/run/get?run=${firstCar.runId}&kind=prompt`, server.url));
      assert.equal(promptResponse.status, 200, await promptResponse.clone().text());
      const promptPayload = await promptResponse.json() as { files?: Array<{ text?: string | null }> };
      const noteMatch = promptPayload.files?.[0]?.text?.match(/alpacawork automation input --task (T\d+) --request ([0-9a-f-]{36})/);
      assert.ok(noteMatch, 'Run prompt should carry the automation input command with a UUID request ID');
      assert.equal(noteMatch[1], firstCar.taskId);

      for (const query of [`task=${firstCar.taskId}`, `task=${firstCar.taskId}&request=${noteMatch[2]}`]) {
        const inputResponse = await fetch(new URL(`/api/commands/automation/input?${query}`, server.url));
        assert.equal(inputResponse.status, 200, await inputResponse.clone().text());
        const parsedInput = automationInputResultSchema.parse(await inputResponse.json());
        assert.deepEqual(parsedInput, { automation: null, run: null, data: { test: 'retry.spec.ts' } });
      }
      // Saved reference data deeper than the new input limit remains readable.
      const deepInput = (() => { let value: unknown = 0; for (let index = 0; index < 65; index++) value = [value]; return value; })();
      {
        const store = new ControlStore(f.root);
        try {
          store.write(db => {
            db.prepare('UPDATE automation_task_inputs SET data=? WHERE task_id=?').run(JSON.stringify(deepInput), firstCar.taskId);
          });
        } finally { store.close(); }
      }
      const deepResponse = await fetch(new URL(`/api/commands/automation/input?task=${firstCar.taskId}`, server.url));
      assert.equal(deepResponse.status, 200, await deepResponse.clone().text());
      assert.deepEqual(automationInputResultSchema.parse(await deepResponse.json()), {
        automation: null, run: null, data: deepInput,
      });

      // A purged input retains its request and returns data: null.
      {
        const store = new ControlStore(f.root);
        try {
          store.write(db => { db.prepare('UPDATE automation_task_inputs SET data=NULL WHERE task_id=?').run(firstCar.taskId); });
        } finally { store.close(); }
        for (const query of [`task=${firstCar.taskId}`, `task=${firstCar.taskId}&request=${noteMatch[2]}`]) {
          const purgedResponse = await fetch(new URL(`/api/commands/automation/input?${query}`, server.url));
          assert.equal(purgedResponse.status, 200, await purgedResponse.clone().text());
          assert.deepEqual(automationInputResultSchema.parse(await purgedResponse.json()), {
            automation: null, run: null, data: null,
          });
        }
      }

      // 4. tasks.get & runs.get return full details.
      const detail = await client.tasks.get({ taskId: firstCar.taskId });
      assert.equal(detail.task.id, firstCar.taskId);
      assert.equal(detail.task.projectId, f.project);
      assert.equal(detail.task.owner?.agent, 'claude');
      assert.equal(detail.task.lastRun?.id, firstCar.runId);
      assert.equal(detail.task.waitingFor, 'ai');
      assert.equal(detail.task.canRequest, true);

      const runDetail = await client.runs.get({ runId: firstCar.runId });
      assert.equal(runDetail.run.id, firstCar.runId);
      assert.equal(runDetail.run.actualRunId, firstCar.runId);
      assert.equal(runDetail.run.taskId, firstCar.taskId);
      assert.equal(runDetail.run.automation, null);
      assert.equal(runDetail.run.preview, false);

      // 5. Passing `ai` on tasks.request when an owner is already assigned throws invalid.
      await assert.rejects(
        client.tasks.request({ taskId: firstCar.taskId, instruction: 'More work', ai: { agent: 'codex' } }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'invalid' && error.operation === 'tasks.request',
      );

      // 6. tasks.comment, tasks.stop, and tasks.wait (immediate return once stopped).
      const commented = await client.tasks.comment({
        taskId: firstCar.taskId, title: 'Status note', description: 'Recorded from external SDK',
      });
      assert.equal(commented.taskId, firstCar.taskId);
      assert.equal(commented.preview, false);

      const stopped = await client.tasks.stop({ taskId: firstCar.taskId });
      assert.deepEqual(stopped, { taskId: firstCar.taskId, preview: false });

      const waitedStopped = await client.tasks.wait({ taskId: firstCar.taskId }, { timeoutMs: 5_000 });
      assert.equal(waitedStopped.task.state, 'stopped');
      assert.equal(waitedStopped.task.waitingFor, null);

      // 7. tasks.create (without requesting) + tasks.request + tasks.list state array filter & pagination.
      await assert.rejects(
        client.tasks.create({ projectId: 'P999999', title: 'Missing project' }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'not_found'
          && error.operation === 'tasks.create'
          && (error.detail as { project?: string } | null)?.project === 'P999999',
      );
      const second = await client.tasks.create({ projectId: f.project, title: 'Second task', awaitReview: true });
      assert.equal(second.preview, false);
      const secondDetail = await client.tasks.get({ taskId: second.taskId });
      assert.equal(secondDetail.task.owner, null);
      assert.equal(secondDetail.task.waitingFor, null);
      assert.equal(secondDetail.task.userRequested, true);

      // 7b. A responsible head Run in needs_review makes canRequest false and rejects tasks.request with conflict.
      const reviewTask = await client.tasks.createAndRequest({
        projectId: f.project, title: 'Needs review task', instruction: 'Start work',
      });
      {
        const runs = new RunStore(f.root, { busyTimeoutMs: 5_000 });
        try {
          runs.write(tx => {
            let current = tx.get(reviewTask.runId);
            assert.ok(current, 'Run should exist');
            const now = new Date().toISOString();
            if (current.state === 'queued') {
              current = { ...current, state: 'running', started_at: now };
              tx.update(current);
            }
            if (current.state === 'running') {
              tx.update({ ...current, state: 'needs_review', reason: 'manager_lost', ended_at: now });
            }
          });
        } finally { runs.close(); }
      }
      const needsReviewDetail = await client.tasks.get({ taskId: reviewTask.taskId });
      assert.equal(needsReviewDetail.task.canRequest, false);
      await assert.rejects(
        client.tasks.request({ taskId: reviewTask.taskId, instruction: 'Should conflict while needs_review' }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'conflict' && error.operation === 'tasks.request',
      );

      const page1 = await client.tasks.list({ projectId: f.project, state: ['todo', 'stopped'], limit: 1 });
      assert.equal(page1.tasks.length, 1);
      assert.ok(page1.nextCursor !== null);
      const page2 = await client.tasks.list({
        projectId: f.project, state: ['todo', 'stopped'], limit: 1, cursor: page1.nextCursor!,
      });
      assert.equal(page2.tasks.length, 1);
      assert.notEqual(page2.tasks[0]!.id, page1.tasks[0]!.id);

      // 8. tasks.wait polls until waitingFor leaves 'ai', and times out / aborts properly.
      const third = await client.tasks.createAndRequest({
        projectId: f.project, title: 'Waiting task', instruction: 'Work on it',
      });
      await assert.rejects(
        client.tasks.wait({ taskId: third.taskId }, { timeoutMs: 35 }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'timeout' && error.operation === 'tasks.wait',
      );
      const controller = new AbortController();
      setTimeout(() => controller.abort('stop-waiting'), 20);
      await assert.rejects(
        client.tasks.wait({ taskId: third.taskId }, { timeoutMs: 5_000, abortSignal: controller.signal }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'aborted' && error.operation === 'tasks.wait',
      );
      const waitPromise = client.tasks.wait({ taskId: third.taskId }, { timeoutMs: 5_000 });
      setTimeout(() => { void client.tasks.stop({ taskId: third.taskId }); }, 25);
      const settled = await waitPromise;
      assert.equal(settled.task.state, 'stopped');
      assert.equal(settled.task.waitingFor, null);

      // 9. tasks.answer: answers open user question (idempotent by opId), rejects closed question (conflict)
      //    and non-user question (forbidden).
      const parentForQuestions = await f.task('Question parent task');
      const parentSeat = await f.work(parentForQuestions);
      const userQuestionId = await f.ask(parentSeat, 'user');

      const childForQuestions = await f.task('Question child task', { parentId: parentForQuestions.id });
      const childSeat = await f.work(childForQuestions, parentSeat);
      const parentQuestionId = await f.ask(childSeat);

      const otherProject = (await f.commands.create({
        kind: 'project', parentId: f.project, userRequested: null, tasks: [{ title: 'Other project' }],
      })).tasks[0]!;
      const otherTask = await client.tasks.create({ projectId: otherProject.id, title: 'Other project task' });
      const runIdForAuth = parentSeat.runId;
      const runToken = issueRunCredential(f.root, runIdForAuth);

      const gotQuestion = await client.tasks.get({ taskId: parentForQuestions.id });
      assert.equal(gotQuestion.task.question?.id, userQuestionId);

      const answerOpId = `ans-${randomUUID()}`;
      const answered = await client.tasks.answer({ questionId: userQuestionId, answer: 'Pick A' }, { opId: answerOpId });
      assert.deepEqual(answered, { taskId: parentForQuestions.id });
      const replayedAnswer = await client.tasks.answer({ questionId: userQuestionId, answer: 'Pick A' }, { opId: answerOpId });
      assert.deepEqual(replayedAnswer, answered);

      // Answering the same now-closed question with a new opId throws conflict.
      await assert.rejects(
        client.tasks.answer({ questionId: userQuestionId, answer: 'Pick B' }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'conflict' && error.operation === 'tasks.answer',
      );
      // Answering a non-user question throws forbidden.
      await assert.rejects(
        client.tasks.answer({ questionId: parentQuestionId, answer: 'Trying as user' }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'forbidden' && error.operation === 'tasks.answer',
      );

      // 9b. External runs.get reads automation agent Runs (respecting readScope) and hides pre-enable review Runs.
      let ownAgentRunId = '';
      let globalAgentRunId = '';
      let otherAgentRunId = '';
      let reviewRunId = '';
      {
        const runs = new RunStore(f.root, { busyTimeoutMs: 5_000 });
        try {
          const baseRun = runs.runtimeGet(firstCar.runId as never);
          assert.ok(baseRun, 'Base task run should exist');
          const deadlineAt = new Date(Date.now() + 60_000).toISOString();
          const startedAt = new Date().toISOString();
          const endedAt = new Date().toISOString();
          runs.write(tx => {
            const ownAgent = tx.createAutomationRun({
              agent: baseRun.agent,
              session: null,
              launch: baseRun.launch,
              automation: {
                automationId: 'A1',
                runNumber: 1,
                previewId: null,
                operationId: randomUUID(),
                kind: 'agent',
                projectId: f.project,
                deadlineAt,
              },
            }, 'own agent prompt');
            tx.update({ ...ownAgent, state: 'running', started_at: startedAt, pids: { manager: 1, agent: 2 } });
            tx.finish({ ...tx.runtimeGet(ownAgent.id)!, state: 'succeeded', ended_at: endedAt }, { state: 'present', text: 'Own agent reply' });
            ownAgentRunId = ownAgent.id;

            const globalAgent = tx.createAutomationRun({
              agent: baseRun.agent,
              session: null,
              launch: baseRun.launch,
              automation: {
                automationId: 'A2',
                runNumber: 1,
                previewId: null,
                operationId: randomUUID(),
                kind: 'agent',
                projectId: null,
                deadlineAt,
              },
            }, 'global agent prompt');
            tx.update({ ...globalAgent, state: 'running', started_at: startedAt, pids: { manager: 1, agent: 2 } });
            tx.finish({ ...tx.runtimeGet(globalAgent.id)!, state: 'succeeded', ended_at: endedAt }, { state: 'present', text: 'Global agent reply' });
            globalAgentRunId = globalAgent.id;

            const otherAgent = tx.createAutomationRun({
              agent: baseRun.agent,
              session: null,
              launch: baseRun.launch,
              automation: {
                automationId: 'A3',
                runNumber: 1,
                previewId: null,
                operationId: randomUUID(),
                kind: 'agent',
                projectId: otherProject.id,
                deadlineAt,
              },
            }, 'other project agent prompt');
            tx.update({ ...otherAgent, state: 'running', started_at: startedAt, pids: { manager: 1, agent: 2 } });
            tx.finish({ ...tx.runtimeGet(otherAgent.id)!, state: 'succeeded', ended_at: endedAt }, { state: 'present', text: 'Other agent reply' });
            otherAgentRunId = otherAgent.id;

            const review = tx.createAutomationRun({
              agent: baseRun.agent,
              session: null,
              launch: baseRun.launch,
              automation: {
                automationId: 'A1',
                runNumber: null,
                previewId: null,
                operationId: null,
                kind: 'review',
                projectId: null,
                deadlineAt,
              },
            }, 'review prompt');
            tx.update({ ...review, state: 'running', started_at: startedAt, pids: { manager: 1, agent: 2 } });
            tx.finish({ ...tx.runtimeGet(review.id)!, state: 'succeeded', ended_at: endedAt }, { state: 'present', text: 'Review reply' });
            reviewRunId = review.id;
          });
        } finally { runs.close(); }
      }
      const ownAgentDetail = await client.runs.get({ runId: ownAgentRunId });
      assert.equal(ownAgentDetail.run.id, ownAgentRunId);
      assert.equal(ownAgentDetail.run.reply, 'Own agent reply');
      assert.deepEqual(ownAgentDetail.run.automation, { automationId: 'A1', runNumber: 1, kind: 'agent' });
      const globalAgentDetail = await client.runs.get({ runId: globalAgentRunId });
      assert.equal(globalAgentDetail.run.id, globalAgentRunId);
      assert.equal(globalAgentDetail.run.reply, 'Global agent reply');
      assert.deepEqual(globalAgentDetail.run.automation, { automationId: 'A2', runNumber: 1, kind: 'agent' });
      await assert.rejects(
        client.runs.get({ runId: reviewRunId }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'not_found' && error.operation === 'runs.get',
      );

      // 10. Task Run credential (ALPACAWORK_RUN + ALPACAWORK_RUN_TOKEN):
      //     can read own project & comment, cross-project read -> not_found, writes & coordinator -> forbidden.
      await withEnv({ ALPACAWORK_RUN: runIdForAuth, ALPACAWORK_RUN_TOKEN: runToken }, async () => {
        const ownRead = await client.tasks.get({ taskId: firstCar.taskId });
        assert.equal(ownRead.task.id, firstCar.taskId);
        const ownComment = await client.tasks.comment({
          taskId: firstCar.taskId, title: 'Run note', description: 'Allowed for own project',
        });
        assert.equal(ownComment.taskId, firstCar.taskId);
        const ownRun = await client.runs.get({ runId: firstCar.runId });
        assert.equal(ownRun.run.id, firstCar.runId);
        const ownAutoRun = await client.runs.get({ runId: ownAgentRunId });
        assert.equal(ownAutoRun.run.id, ownAgentRunId);

        await assert.rejects(
          client.runs.get({ runId: otherAgentRunId }),
          (error: unknown) => error instanceof AlpacaworkError && error.code === 'not_found',
        );
        await assert.rejects(
          client.runs.get({ runId: globalAgentRunId }),
          (error: unknown) => error instanceof AlpacaworkError && error.code === 'not_found',
        );
        await assert.rejects(
          client.runs.get({ runId: reviewRunId }),
          (error: unknown) => error instanceof AlpacaworkError && error.code === 'not_found',
        );
        await assert.rejects(
          client.tasks.get({ taskId: otherTask.taskId }),
          (error: unknown) => error instanceof AlpacaworkError && error.code === 'not_found',
        );
        await assert.rejects(
          client.tasks.create({ projectId: f.project, title: 'Forbidden from run' }),
          (error: unknown) => error instanceof AlpacaworkError && error.code === 'forbidden',
        );
        await assert.rejects(
          client.tasks.answer({ questionId: userQuestionId, answer: 'No' }),
          (error: unknown) => error instanceof AlpacaworkError && error.code === 'forbidden',
        );
        await assert.rejects(
          client.coordinator.getContext(),
          (error: unknown) => error instanceof AlpacaworkError && error.code === 'forbidden',
        );
      });

      // 11. ALPACAWORK_RUN without ALPACAWORK_RUN_TOKEN fails with forbidden (matching the CLI).
      await withEnv({ ALPACAWORK_RUN: runIdForAuth, ALPACAWORK_RUN_TOKEN: undefined }, async () => {
        await assert.rejects(
          client.tasks.get({ taskId: firstCar.taskId }),
          (error: unknown) => error instanceof AlpacaworkError && error.code === 'forbidden',
        );
      });
    } finally {
      await server.close();
    }
  },
);

test('a run that is still working can be stopped', { timeout: 60_000 }, async t => {
  const { f, server, edit, view } = await realServer(t);
  const files = `export const config = { on: { event: 'signal' }, limits: { perDay: 10 } };
/** Wait until the test stops this run. */
export async function run() {
  await new Promise(resolve => setTimeout(resolve, 60_000));
  return { summary: 'Too late' };
}`;
  const draft = draftAt(f.root, f.project, 'SDK long run', files);
  const client = new AlpacaworkClient({ server: server.url });
  const current = await view(draft.id);
  await edit('enable', { automation: draft.id, expectedHash: current.hash, acknowledgeReview: true, reason: 'Synthetic enable' });
  try {
    const sent = await client.automations.signal({ automationId: draft.id, key: 'stop-1', data: {} });
    const running = await until(() => client.automations.runs.list({ automationId: draft.id }), page =>
      page.runs.some(row => row.state === 'running' && row.phase === 'run'), 'the running run');
    const row = running.runs.find(item => item.state === 'running')!;
    const stopped = await client.automations.runs.stop({
      automationId: draft.id, runNumber: row.number, expectedRunVersion: row.version,
    });
    assert.equal(stopped.automation.id, draft.id);
    const finished = await until(() => client.automations.runs.get({ automationId: draft.id, runNumber: row.number }),
      value => value.run.finishedAt !== null, 'the stopped run');
    assert.equal(finished.run.state, 'stopped');
    assert.equal(sent.receipt.status, 'accepted');
  } finally {
    await server.close();
  }
});

test('ALPACAWORK_PROGRAM_TOKEN works against a real server for writes, reads, and ai alias validation',
  { timeout: 60_000 }, async t => {
    const { f, server, edit, view } = await realServer(t, { configureAgents: true });
    const credentialFile = join(f.root, 'program-credential.json');
    const files = `import { writeFile } from 'node:fs/promises';
export const config = {
  on: { event: 'signal' },
  limits: { perDay: 10, tasksPerRun: 2 },
  uses: { ai: { worker: { agent: 'claude', model: 'sonnet', effort: 'high' } } },
};
/** Expose the live program token to the test until aborted. */
export async function run(_event, context) {
  await writeFile(${JSON.stringify(credentialFile)}, JSON.stringify({
    token: process.env.ALPACAWORK_PROGRAM_TOKEN,
    restoreId: process.env.ALPACAWORK_PROGRAM_RESTORE_ID,
  }), { mode: 0o600 });
  if (!context.abortSignal.aborted) {
    await new Promise(resolve => context.abortSignal.addEventListener('abort', resolve, { once: true }));
  }
  return { summary: 'Done' };
}`;
    const draft = draftAt(f.root, f.project, 'SDK program token bridge', files);
    const client = new AlpacaworkClient({ server: server.url });
    const current = await view(draft.id);
    await edit('enable', { automation: draft.id, expectedHash: current.hash, acknowledgeReview: true, reason: 'Synthetic enable' });
    try {
      await client.automations.signal({ automationId: draft.id, key: 'prog-live-1', data: {} });
      const credential = await until(async () => {
        if (!existsSync(credentialFile)) return null;
        const raw = readFileSync(credentialFile, 'utf8');
        return raw ? JSON.parse(raw) as { token: string; restoreId: string } : null;
      }, (value): value is { token: string; restoreId: string } => Boolean(value?.token && value?.restoreId),
      'the live automation program token');

      // Outside an automation, passing a string AI alias throws invalid.
      await assert.rejects(
        client.tasks.createAndRequest({ projectId: f.project, title: 'Bad alias', instruction: 'No', ai: 'worker' as never }),
        (error: unknown) => error instanceof AlpacaworkError && error.code === 'invalid' &&
          error.operation === 'tasks.createAndRequest',
      );

      const nested = (depth: number) => {
        let value: unknown = 0;
        for (let index = 0; index < depth; index++) value = [value];
        return value;
      };
      await withEnv({ ALPACAWORK_PROGRAM_TOKEN: credential.token, ALPACAWORK_PROGRAM_RESTORE_ID: credential.restoreId }, async () => {
        // Inside an automation, passing an external { agent } object throws invalid.
        await assert.rejects(
          client.tasks.createAndRequest({
            projectId: f.project, title: 'Bad object ai', instruction: 'No', ai: { agent: 'claude' },
          }),
          (error: unknown) => error instanceof AlpacaworkError && error.code === 'invalid' &&
            error.operation === 'tasks.createAndRequest',
        );

        // Write operation with declared AI alias and data at the JSON value limit succeeds through automation/operate.
        const created = await client.tasks.createAndRequest({
          projectId: f.project, title: 'Created via program token', instruction: 'Check it', ai: 'worker' as never, data: nested(64) as never,
        });
        assert.equal(created.preview, false);
        assert.match(created.taskId, /^T[1-9][0-9]*$/);
        assert.match(created.runId, /^R[1-9][0-9]*$/);
        await assert.rejects(client.tasks.createAndRequest({
          projectId: f.project, title: 'Too deep via program token', instruction: 'No', ai: 'worker' as never, data: nested(65) as never,
        }), (error: unknown) => error instanceof AlpacaworkError && error.code === 'invalid' &&
          error.operation === 'tasks.createAndRequest' && error.opId === null);

        // Read operations (tasks.list and tasks.get) succeed through automation/operate.
        const listed = await client.tasks.list({ projectId: f.project });
        assert.ok(listed.tasks.some(item => item.id === created.taskId && item.title === 'Created via program token'));
        const detail = await client.tasks.get({ taskId: created.taskId });
        assert.equal(detail.task.id, created.taskId);
        assert.equal(detail.task.owner?.agent, 'claude');
      });

      await edit('disable', { automation: draft.id, reason: 'Synthetic disable' });
    } finally {
      await server.close();
    }
  },
);

// ---- fake servers: carry-over, retries, redirects, program routing, and unencrypted origins ----

interface FakeRequest { method: string; url: URL; headers: IncomingMessage['headers']; body: string }

async function fakeServer(t: TestContext, handler: (request: FakeRequest, response: ServerResponse) => void) {
  const requests: FakeRequest[] = [];
  const http = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const captured = { method: request.method ?? 'GET', url: new URL(request.url ?? '/', `http://127.0.0.1`),
        headers: request.headers, body: Buffer.concat(chunks).toString('utf8') };
      requests.push(captured);
      handler(captured, response);
    });
  });
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => http.close(() => resolve())));
  const port = (http.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, requests };
}

const identity = { protocol: 2, restoreId: 'initial' } as const;
const receipt = automationSignalResultSchema.parse({
  automation: { id: 'A1', project: null },
  receipt: { id: randomUUID(), at: '2026-12-13T00:00:00.000Z', runNumber: 1, status: 'accepted', reasonKind: null },
  duplicate: false,
});

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}
function problem(response: ServerResponse, status: number, code: string, retry: string, detail?: unknown) {
  json(response, status, { error: { code, message: code, retry, ...(detail !== undefined ? { detail } : {}) } });
}

test('ALPACAWORK_PROGRAM_TOKEN requires ALPACAWORK_PROGRAM_RESTORE_ID', async () => {
  await withEnv({ ALPACAWORK_PROGRAM_TOKEN: 'e'.repeat(64), ALPACAWORK_PROGRAM_RESTORE_ID: undefined }, async () => {
    assert.throws(() => resolveCallerAuth('tasks.get'),
      (error: unknown) => error instanceof AlpacaworkError && error.code === 'forbidden'
        && error.message === 'Missing automation program restore identity.');
  });
});

test('ALPACAWORK_PROGRAM_TOKEN routes shared operations through automation/operate', async t => {
  const at = '2026-12-15T00:00:00.000Z';
  const taskDetail = {
    id: 'T1', projectId: 'P1', parentId: null, title: 'Task', state: 'done', held: false, waitingFor: null,
    userRequested: false, origin: null, createdAt: at, updatedAt: at, preview: false, owner: null, lastRun: null,
    canRequest: true, report: null, question: null, values: {}, records: [], skills: null,
  };
  const g = await fakeServer(t, (request, response) => {
    assert.equal(request.url.pathname, '/api/commands/automation/operate');
    assert.equal(request.headers.authorization, `Alpacawork-Program ${'c'.repeat(64)}`);
    assert.equal(request.headers['x-alpacawork-restore-id'], 'initial');
    const body = JSON.parse(request.body) as { operation: string; input: Record<string, unknown>; timeoutMs?: number };
    if (body.operation === 'tasks.wait') {
      assert.equal(typeof body.timeoutMs, 'number');
      return json(response, 200, { task: taskDetail });
    }
    if (body.operation === 'coordinator.getContext') return json(response, 200, { memo: null, messages: [], truncated: false });
    return problem(response, 403, 'forbidden', 'fix');
  });
  const client = new AlpacaworkClient({ server: g.url });
  await withEnv({ ALPACAWORK_PROGRAM_TOKEN: 'c'.repeat(64), ALPACAWORK_PROGRAM_RESTORE_ID: 'initial' }, async () => {
    const waited = await client.tasks.wait({ taskId: 'T1' }, { timeoutMs: 45_000 });
    assert.equal(waited.task.id, 'T1');
    const ctx = await client.coordinator.getContext();
    assert.equal(ctx.truncated, false);
  });
  assert.equal(g.requests.length, 2);
});

test('a lost write carries its unknown result through a later refusal', async t => {
  const counts = new Map<string, number>();
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    const count = (counts.get(request.url.pathname) ?? 0) + 1;
    counts.set(request.url.pathname, count);
    if (count === 1) { response.destroy(); return; }
    problem(response, 409, 'restore_changed', 'fix');
  });
  const client = new AlpacaworkClient({ server: g.url });
  await assert.rejects(client.automations.signal({ automationId: 'A1' }, { opId: 'lost-op' }), (error: unknown) => {
    assert.ok(error instanceof AlpacaworkError);
    assert.equal(error.code, 'unknown_result');
    assert.equal(error.operation, 'automations.signal');
    assert.equal(error.opId, 'lost-op');
    assert.ok(error.cause instanceof AlpacaworkError);
    assert.equal((error.cause as AlpacaworkError).code, 'conflict');
    return true;
  });
  assert.equal(g.requests.filter(row => row.url.pathname === '/api/commands/automation/signal').length, 2);
});

test('retries keep the same opId, restore and body bytes', async t => {
  const counts = new Map<string, number>();
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    const count = (counts.get(request.url.pathname) ?? 0) + 1;
    counts.set(request.url.pathname, count);
    if (count === 1) { response.destroy(); return; }
    json(response, 200, receipt);
  });
  const client = new AlpacaworkClient({ server: g.url });
  const sent = await client.automations.signal({ automationId: 'A1', key: 'k', data: { a: 1 } }, { opId: 'same-op' });
  assert.equal(sent.duplicate, false);
  const writes = g.requests.filter(row => row.url.pathname === '/api/commands/automation/signal');
  assert.equal(writes.length, 2);
  assert.equal(writes[0]!.headers['x-alpacawork-op-id'], 'same-op');
  assert.equal(writes[1]!.headers['x-alpacawork-op-id'], 'same-op');
  assert.equal(writes[0]!.headers['x-alpacawork-restore-id'], writes[1]!.headers['x-alpacawork-restore-id']);
  assert.equal(writes[0]!.body, writes[1]!.body);
});

test('a first-answer refusal is mapped to its error code, not unknown_result', async t => {
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    problem(response, 409, 'restore_changed', 'fix');
  });
  const client = new AlpacaworkClient({ server: g.url });
  await assert.rejects(client.automations.signal({ automationId: 'A1' }), (error: unknown) => {
    assert.ok(error instanceof AlpacaworkError);
    assert.equal(error.code, 'conflict');
    assert.equal(error.operation, 'automations.signal');
    assert.ok(error.opId !== null);
    assert.deepEqual(error.detail, { reason: 'restore_changed' });
    return true;
  });
  assert.equal(g.requests.filter(row => row.url.pathname === '/api/commands/automation/signal').length, 1);
});

test('a retryable refusal is not retried and a check refusal exhausts three attempts', async t => {
  const busy = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    problem(response, 503, 'runs_unavailable', 'later', {
      code: 'temporary', operation: 'tasks.request', detail: { reason: 'no_ai' },
    });
  });
  await assert.rejects(new AlpacaworkClient({ server: busy.url }).tasks.request({ taskId: 'T1', instruction: 'Run' }),
    (error: unknown) => error instanceof AlpacaworkError && error.code === 'temporary' &&
      (error.detail as { reason?: string } | null)?.reason === 'no_ai');
  assert.equal(busy.requests.filter(row => row.url.pathname === '/api/commands/sdk/task/request').length, 1);

  const unavailable = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    problem(response, 503, 'unavailable', 'check');
  });
  await assert.rejects(new AlpacaworkClient({ server: unavailable.url }).automations.signal({ automationId: 'A1' }),
    (error: unknown) => error instanceof AlpacaworkError && error.code === 'unknown_result');
  assert.equal(unavailable.requests.filter(row => row.url.pathname === '/api/commands/automation/signal').length, 3);
});

test('operateProblem envelopes unwrap inner detail without overwriting reason', async t => {
  const { f, server } = await realServer(t, { configureAgents: false, disablePolling: true });
  writeFixtureAgentConfig(join(f.root, 'config.yaml'), {
    agents: { disabled: { ...fixtureAgentSetting('claude'), enabled: false } },
  }, { tasks: [] }, undefined, { mode: 0o600 });
  try {
    const client = new AlpacaworkClient({ server: server.url });
    const created = await client.tasks.create({ projectId: f.project, title: 'No AI configured' });
    await assert.rejects(
      client.tasks.request({ taskId: created.taskId, instruction: 'Run without configured AI', ai: { agent: 'disabled' } }),
      (error: unknown) => {
        assert.ok(error instanceof AlpacaworkError);
        assert.equal(error.code, 'temporary');
        assert.equal(error.operation, 'tasks.request');
        assert.deepEqual(error.detail, { reason: 'no_ai' });
        return true;
      },
    );
  } finally {
    await server.close();
  }

  const envelope = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    if (request.url.pathname === '/api/commands/sdk/task/get') {
      return problem(response, 404, 'not_found', 'fix', { code: 'not_found', operation: 'tasks.get' });
    }
    return problem(response, 400, 'invalid_input', 'fix', {
      code: 'invalid', operation: 'tasks.request', detail: { phase: 'input' },
    });
  });
  const mockClient = new AlpacaworkClient({ server: envelope.url });
  await assert.rejects(mockClient.tasks.get({ taskId: 'T1' }), (error: unknown) => {
    assert.ok(error instanceof AlpacaworkError);
    assert.equal(error.code, 'not_found');
    assert.equal(error.detail, null);
    return true;
  });
  await assert.rejects(mockClient.tasks.request({ taskId: 'T1', instruction: 'Bad' }), (error: unknown) => {
    assert.ok(error instanceof AlpacaworkError);
    assert.equal(error.code, 'invalid');
    assert.deepEqual(error.detail, { phase: 'input' });
    return true;
  });
});

test('no-input automation operations pass their first argument as call options', async t => {
  const runner = fileURLToPath(new URL('../apps/backend/test-dist/automations/bundle-entry.js', import.meta.url));
  const cwd = await mkdtemp(join(tmpdir(), 'alpacawork-no-input-ops-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const entry = join(cwd, 'main.ts');
  await writeFile(join(cwd, 'package.json'), '{"type":"module"}');
  await writeFile(entry, `
    export const config = { on: { event: 'schedule' }, limits: { perDay: 1 }, uses: { coordinator: true } };
    export async function run(_event, context) {
      await context.automation.get({ timeoutMs: 5000 });
      await context.coordinator.getContext({ timeoutMs: 5000 });
      await context.automation.disable({ timeoutMs: 5000 });
      return { summary: 'ok' };
    }
  `);
  const observed: Array<{ name: string; input: unknown; timeoutMs: number | undefined }> = [];
  const at = new Date().toISOString();
  const launch: BundleLaunch = {
    cwd, entry, preview: false, timeoutMinutes: 1,
    event: { kind: 'schedule', ref: at, at, scheduledAt: at, manual: true },
  };
  const completion = await runAutomationBundle(launch, {
    recordIdentity: () => {},
    beforeImport: () => true,
    beforeRun: () => ({ allowed: true }),
    operate: (_phase, name, input, _signal, _number, options) => {
      observed.push({ name, input, timeoutMs: options?.timeoutMs });
      if (name === 'automation.get') return { today: { runs: 0, tasksCreated: 0, aiCalls: 0 } };
      if (name === 'coordinator.getContext') return { memo: null, messages: [], truncated: false };
      return { preview: false };
    },
  }, undefined, runner);
  assert.equal(completion.outcome?.state, 'done');
  assert.deepEqual(observed, [
    { name: 'automation.get', input: {}, timeoutMs: 5000 },
    { name: 'coordinator.getContext', input: {}, timeoutMs: 5000 },
    { name: 'automation.disable', input: {}, timeoutMs: 5000 },
  ]);
});

test('ALPACAWORK_PROGRAM_TOKEN tasks.wait rethrows server timeout immediately while still retrying transport faults', async t => {
  const at = '2026-12-15T00:00:00.000Z';
  const settled = {
    id: 'T1', projectId: 'P1', parentId: null, title: 'Task', state: 'done', held: false, waitingFor: null,
    userRequested: false, origin: null, createdAt: at, updatedAt: at, preview: false, owner: null, lastRun: null,
    canRequest: true, report: null, question: null, values: {}, records: [], skills: null,
  };
  const timedOut = await fakeServer(t, (_request, response) => {
    problem(response, 503, 'runs_unavailable', 'later', {
      code: 'timeout', operation: 'tasks.wait', detail: { phase: 'run' },
    });
  });
  await withEnv({ ALPACAWORK_PROGRAM_TOKEN: 'd'.repeat(64), ALPACAWORK_PROGRAM_RESTORE_ID: 'initial' }, async () => {
    await assert.rejects(
      new AlpacaworkClient({ server: timedOut.url }).tasks.wait({ taskId: 'T1' }, { timeoutMs: 250 }),
      (error: unknown) => {
        assert.ok(error instanceof AlpacaworkError);
        assert.equal(error.code, 'timeout');
        assert.equal(error.operation, 'tasks.wait');
        assert.deepEqual(error.detail, { phase: 'run' });
        return true;
      },
    );
  });
  assert.equal(timedOut.requests.length, 1);

  let attempts = 0;
  const flaky = await fakeServer(t, (_request, response) => {
    attempts += 1;
    if (attempts === 1) { response.destroy(); return; }
    json(response, 200, { task: settled });
  });
  await withEnv({ ALPACAWORK_PROGRAM_TOKEN: 'd'.repeat(64), ALPACAWORK_PROGRAM_RESTORE_ID: 'initial' }, async () => {
    const waited = await new AlpacaworkClient({ server: flaky.url }).tasks.wait({ taskId: 'T1' }, { timeoutMs: 5_000 });
    assert.equal(waited.task.id, 'T1');
  });
  assert.equal(attempts, 2);
});

test('post-send abort on a write becomes unknown_result while pre-send abort becomes aborted', async t => {
  const pre = new AbortController();
  pre.abort('too-early');
  let fetched = false;
  const preClient = new AlpacaworkClient({
    server: 'http://127.0.0.1:4317',
    fetch: async () => { fetched = true; return Response.json(identity); },
  });
  await assert.rejects(preClient.tasks.create({ projectId: 'P1', title: 'T' }, { abortSignal: pre.signal }),
    (error: unknown) => error instanceof AlpacaworkError && error.code === 'aborted' && error.operation === 'tasks.create');
  assert.equal(fetched, false);

  const post = new AbortController();
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    post.abort('mid-flight');
    setTimeout(() => response.destroy(), 50);
  });
  const client = new AlpacaworkClient({ server: g.url });
  await assert.rejects(
    client.tasks.create({ projectId: 'P1', title: 'T' }, { abortSignal: post.signal, opId: 'abort-op' }),
    (error: unknown) => error instanceof AlpacaworkError && error.code === 'unknown_result' && error.opId === 'abort-op',
  );
});

test('an HTML 502 on a write is unknown_result after 3 attempts', async t => {
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    response.writeHead(502, { 'content-type': 'text/html' });
    response.end('<html><body>Bad gateway</body></html>');
  });
  const client = new AlpacaworkClient({ server: g.url });
  await assert.rejects(client.automations.signal({ automationId: 'A1' }), (error: unknown) => {
    assert.ok(error instanceof AlpacaworkError);
    assert.equal(error.code, 'unknown_result');
    assert.ok(error.cause instanceof AlpacaworkError);
    assert.equal((error.cause as AlpacaworkError).code, 'temporary');
    return true;
  });
  assert.equal(g.requests.filter(row => row.url.pathname === '/api/commands/automation/signal').length, 3);
});

test('success answers that lack the generated fields are rejected', async t => {
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    if (request.url.pathname === '/api/commands/automation/signal') return json(response, 200, {});
    if (request.url.pathname === '/api/commands/automation/run/stop') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.url.pathname === '/api/commands/automation/list') return json(response, 200, {});
    if (request.url.pathname === '/api/commands/automation/get') return json(response, 200, { automation: null });
    if (request.url.pathname === '/api/commands/automation/run/list') return json(response, 200, {});
    if (request.url.pathname === '/api/commands/automation/run/get') return json(response, 200, { run: {} });
    return json(response, AUTOMATION_HOOK_STATUS.received, {});
  });
  const client = new AlpacaworkClient({ server: g.url });
  const invalidRead = (error: unknown) => error instanceof AlpacaworkError && error.code === 'temporary' &&
    (error.detail as { reason?: string } | null)?.reason === 'invalid_answer';
  await assert.rejects(client.automations.list(), invalidRead);
  await assert.rejects(client.automations.get({ automationId: 'A1' }), invalidRead);
  await assert.rejects(client.automations.runs.list(), invalidRead);
  await assert.rejects(client.automations.runs.get({ automationId: 'A1', runNumber: 1 }), invalidRead);
  const unconfirmed = (error: unknown) => error instanceof AlpacaworkError && error.code === 'unknown_result' &&
    (error.detail as { reason?: string } | null)?.reason === 'invalid_answer';
  await assert.rejects(client.automations.signal({ automationId: 'A1' }), unconfirmed);
  await assert.rejects(client.automations.runs.stop({ automationId: 'A1', runNumber: 1, expectedRunVersion: 1 }), unconfirmed);
  await assert.rejects(sendHook({ url: `${g.url}/hooks/${'d'.repeat(43)}`, key: 'k', data: {} }), unconfirmed);
});

test('constructor errors throw TypeError and operation argument errors throw AlpacaworkError(invalid)', async () => {
  assert.throws(() => new AlpacaworkClient({ server: 'http://127.0.0.1:4317', timeoutMs: 500.5 }), TypeError);
  assert.throws(() => new AlpacaworkClient({ server: 'http://127.0.0.1:4317', timeoutMs: 0 }), TypeError);
  assert.throws(() => new AlpacaworkClient({ server: 'http://127.0.0.1:4317', timeoutMs: null as unknown as number }), TypeError);
  assert.throws(() => new AlpacaworkClient({
    server: 'http://127.0.0.1:4317', fetch: 123 as unknown as typeof globalThis.fetch,
  }), TypeError);
  assert.throws(() => new AlpacaworkClient({
    server: 'http://127.0.0.1:4317', fetch: null as unknown as typeof globalThis.fetch,
  }), TypeError);
  let called = false;
  const fetch = async () => { called = true; return new Response(null, { status: AUTOMATION_HOOK_STATUS.disabled }); };
  const url = `http://127.0.0.1:4317/hooks/${'e'.repeat(43)}`;
  const isInvalid = (operation: string) => (error: unknown) =>
    error instanceof AlpacaworkError && error.code === 'invalid' && error.operation === operation && error.opId === null;
  await assert.rejects(sendHook({ url, key: 'line\nbreak', data: {} }, { fetch }), isInvalid('sendHook'));
  await assert.rejects(sendHook({ url, key: '日本語', data: {} }, { fetch }), isInvalid('sendHook'));
  await assert.rejects(sendHook({ url, key: 'k', data: {} }, { fetch, timeoutMs: null as unknown as number }), isInvalid('sendHook'));
  await assert.rejects(sendHook({ url, key: 'k', data: {} }, null as unknown as Parameters<typeof sendHook>[1]),
    isInvalid('sendHook'));
  await assert.rejects(sendHook({ url, key: 'k', data: {} }, {
    fetch: 123 as unknown as typeof globalThis.fetch,
  }), isInvalid('sendHook'));
  const client = new AlpacaworkClient({ server: 'http://127.0.0.1:4317', fetch: fetch as typeof globalThis.fetch });
  await assert.rejects(client.automations.list({}, { timeoutMs: 1.5 }), isInvalid('automations.list'));
  await assert.rejects(client.automations.list({}, { timeoutMs: null as unknown as number }), isInvalid('automations.list'));
  await assert.rejects(client.tasks.create({ projectId: 'P1', title: 'T' }, { opId: 'bad\nid' }), isInvalid('tasks.create'));
  await assert.rejects(client.tasks.create({ projectId: 'P1', title: 'T' }, { opId: 'あいう' }), isInvalid('tasks.create'));
  await assert.rejects(client.tasks.create({ projectId: 'P1', title: 'T' }, { opId: 'has space' }), isInvalid('tasks.create'));
  await assert.rejects(client.tasks.create({ projectId: 'P1', title: 'T' }, { opId: '' }), isInvalid('tasks.create'));
  await assert.rejects(client.tasks.create({ projectId: 'P1', title: 'T' }, { opId: 'a'.repeat(257) }), isInvalid('tasks.create'));
  await assert.rejects(client.tasks.request({ taskId: 'T1', instruction: 'Run', ai: 'worker' as never }, { opId: 'unsent-op' }),
    isInvalid('tasks.request'));
  await assert.rejects(client.automations.signal(
    { automationId: 'A1', data: { score: Number.NaN } }, { opId: 'unsent-op' }), isInvalid('automations.signal'));
  await assert.rejects(client.automations.signal(
    { automationId: 'A1', automation: 'A2' } as never, { opId: 'unsent-op' }), isInvalid('automations.signal'));
  await assert.rejects(client.tasks.list({ state: [] }), isInvalid('tasks.list'));
  await assert.rejects(client.tasks.wait({ taskId: 'T1' }, {} as { timeoutMs: number }), isInvalid('tasks.wait'));
  await withEnv({ ALPACAWORK_RUN: 'R1', ALPACAWORK_RUN_TOKEN: undefined }, async () => {
    await assert.rejects(client.tasks.create({ projectId: 'P1', title: 'T' }, { opId: 'unsent-op' }),
      (error: unknown) => error instanceof AlpacaworkError && error.code === 'forbidden' && error.opId === null);
  });
  assert.equal(called, false);
});

test('write data is validated as JSON before any request is sent', async t => {
  let calls = 0;
  const fetch: typeof globalThis.fetch = async () => {
    calls += 1;
    throw new Error('no request may be sent for invalid data');
  };
  const client = new AlpacaworkClient({ server: 'http://127.0.0.1:4317', fetch });
  const url = `http://127.0.0.1:4317/hooks/${'e'.repeat(43)}`;
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  const isInvalid = (operation: string) => (error: unknown) =>
    error instanceof AlpacaworkError && error.code === 'invalid' && error.operation === operation && error.opId === null;
  const nested = (depth: number) => {
    let value: unknown = 1;
    for (let index = 0; index < depth; index++) value = [value];
    return value;
  };
  const symbolKey = { [Symbol('key')]: 1 };
  const symbolArray = Object.assign([1], { [Symbol('key')]: 1 });
  const extraArray = Object.assign([1], { extra: 1 });
  const invalidCases: Array<[string, () => Promise<unknown>]> = [
    ['tasks.request', () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: { score: Number.NaN } })],
    ['tasks.request', () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: symbolKey })],
    ['tasks.request', () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: symbolArray as never })],
    ['tasks.request', () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: extraArray as never })],
    ['automations.signal', () => client.automations.signal({ automationId: 'A1', data: symbolKey })],
    ['automations.signal', () => client.automations.signal({ automationId: 'A1', data: symbolArray as never })],
    ['sendHook', () => sendHook({ url, key: 'k', data: symbolKey }, { fetch })],
    ['sendHook', () => sendHook({ url, key: 'k', data: symbolArray as never }, { fetch })],
    ['tasks.request', () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: { score: Infinity } })],
    ['tasks.request', () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: { score: 1n } as never })],
    ['tasks.request', () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: { fn: () => 1 } as never })],
    ['tasks.request', () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: cycle as never })],
    ['tasks.request', () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: [undefined] as never })],
    ['tasks.createAndRequest', () => client.tasks.createAndRequest({
      projectId: 'P1', title: 'Task', instruction: 'Run', data: { score: Number.NaN },
    })],
    ['automations.signal', () => client.automations.signal({ automationId: 'A1', data: { score: Number.NaN } })],
    ['automations.signal', () => client.automations.signal({ automationId: 'A1', data: cycle as never })],
    ['automations.signal', () => client.automations.signal({ automationId: 'A1', data: { big: 1n } as never })],
    ['sendHook', () => sendHook({ url, key: 'k', data: { score: Number.NaN } }, { fetch })],
    ['sendHook', () => sendHook({ url, key: 'k', data: cycle as never }, { fetch })],
    ['sendHook', () => sendHook({ url, key: 'k', data: { fn: () => 1 } as never }, { fetch })],
    ['sendHook', () => sendHook({ url, key: 'k', data: undefined as never }, { fetch })],
    ['tasks.request', () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: nested(65) as never })],
    ['tasks.request', () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: nested(5000) as never })],
    ['tasks.createAndRequest', () => client.tasks.createAndRequest({
      projectId: 'P1', title: 'Task', instruction: 'Run', data: nested(65) as never,
    })],
    ['automations.signal', () => client.automations.signal({ automationId: 'A1', data: nested(5000) as never })],
    ['sendHook', () => sendHook({ url, key: 'k', data: nested(5000) as never }, { fetch })],
    ['automations.signal', () => client.automations.signal({ automationId: 'A1', data: nested(9) as never })],
    ['sendHook', () => sendHook({ url, key: 'k', data: nested(9) as never }, { fetch })],
  ];
  for (const [operation, call] of invalidCases) {
    await assert.rejects(call(), isInvalid(operation));
  }
  await withEnv({ ALPACAWORK_PROGRAM_TOKEN: 'a'.repeat(64), ALPACAWORK_PROGRAM_RESTORE_ID: 'initial' }, async () => {
    for (const call of [
      () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: { score: Number.NaN } }),
      () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: nested(65) as never }),
      () => client.tasks.request({ taskId: 'T1', instruction: 'Run', data: nested(5000) as never }),
    ]) {
      await assert.rejects(call(), isInvalid('tasks.request'));
    }
  });
  assert.equal(calls, 0);

  let deepBody: string | undefined;
  const deepFetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === '/api/runtime/recovery') return Response.json(identity);
    assert.equal(url.pathname, '/api/commands/sdk/task/request');
    deepBody = String((init as RequestInit | undefined)?.body ?? '');
    return Response.json({ taskId: 'T1', runId: 'R1', preview: false });
  };
  const deepClient = new AlpacaworkClient({ server: 'http://127.0.0.1:4317', fetch: deepFetch });
  const requested = await deepClient.tasks.request({
    taskId: 'T1', instruction: 'Run', data: nested(64) as never,
  });
  assert.deepEqual(requested, { taskId: 'T1', runId: 'R1', preview: false });
  assert.ok(deepBody?.includes('"data":' + '['.repeat(64) + '1' + ']'.repeat(64)),
    'task data at the contract depth limit must be serialized and sent');

  let programBody: string | undefined;
  const programFetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === '/api/runtime/recovery') return Response.json(identity);
    assert.equal(url.pathname, '/api/commands/automation/operate');
    programBody = String((init as RequestInit | undefined)?.body ?? '');
    return Response.json({ taskId: 'T1', runId: 'R1', preview: false });
  };
  await withEnv({ ALPACAWORK_PROGRAM_TOKEN: 'a'.repeat(64), ALPACAWORK_PROGRAM_RESTORE_ID: 'initial' }, async () => {
    const viaProgram = await new AlpacaworkClient({ server: 'http://127.0.0.1:4317', fetch: programFetch }).tasks.request({
      taskId: 'T1', instruction: 'Run', data: nested(64) as never,
    });
    assert.deepEqual(viaProgram, { taskId: 'T1', runId: 'R1', preview: false });
  });
  assert.ok(programBody?.includes('"data":' + '['.repeat(64) + '1' + ']'.repeat(64)),
    'task data at the contract depth limit must pass through automation/operate');

  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    return json(response, 200, receipt);
  });
  const accepted = await new AlpacaworkClient({ server: g.url }).automations.signal(
    { automationId: 'A1', data: nested(8) as never });
  assert.equal(accepted.duplicate, false);
});

test('automations.runs.wait polls until a run finishes and follows the wait rules', async t => {
  const at = '2026-12-17T00:00:00.000Z';
  const run = (state: 'waiting' | 'running' | 'done') => ({
    number: 3, version: 1, digest: 'a'.repeat(64), activationRevision: 1,
    event: { ref: 'r1', manual: false, kind: 'signal' }, mode: 'live', state, phase: null,
    at, lastAt: at, startedAt: state === 'waiting' ? null : at, phaseStartedAt: null,
    runStartedAt: state === 'waiting' ? null : at, finishedAt: state === 'done' ? at : null,
    count: 1, reasonKind: null, reason: null, condition: null, summary: state === 'done' ? 'Done' : null,
    report: null, notify: false, error: null, operations: [], output: [],
  });
  let attempts = 0;
  const recovering = await fakeServer(t, (request, response) => {
    assert.equal(request.url.pathname, '/api/commands/automation/run/get');
    assert.equal(request.url.searchParams.get('automation'), 'A1');
    assert.equal(request.url.searchParams.get('number'), '3');
    attempts += 1;
    if (attempts === 1) { response.destroy(); return; }
    if (attempts === 2) { problem(response, 503, 'unavailable', 'later'); return; }
    json(response, 200, { run: run(attempts === 3 ? 'running' : 'done'), event: null });
  });
  const waited = await new AlpacaworkClient({ server: recovering.url }).automations.runs.wait(
    { automationId: 'A1', runNumber: 3 }, { timeoutMs: 5_000 });
  assert.deepEqual(Object.keys(waited), ['run']);
  assert.equal(waited.run.state, 'done');
  assert.equal(attempts, 4);

  const running = await fakeServer(t, (_request, response) => {
    json(response, 200, { run: run('running'), event: null });
  });
  await assert.rejects(
    new AlpacaworkClient({ server: running.url }).automations.runs.wait({ automationId: 'A1', runNumber: 3 }, { timeoutMs: 40 }),
    (error: unknown) => error instanceof AlpacaworkError && error.code === 'timeout' &&
      error.operation === 'automations.runs.wait',
  );
  assert.ok(running.requests.length >= 2);
  await assert.rejects(
    new AlpacaworkClient({ server: running.url }).automations.runs.wait({ automationId: 'A1', runNumber: 3 }, {} as { timeoutMs: number }),
    (error: unknown) => error instanceof AlpacaworkError && error.code === 'invalid' &&
      error.operation === 'automations.runs.wait' && error.opId === null,
  );
  const controller = new AbortController();
  setTimeout(() => controller.abort('stop-waiting'), 20);
  await assert.rejects(
    new AlpacaworkClient({ server: running.url }).automations.runs.wait(
      { automationId: 'A1', runNumber: 3 }, { timeoutMs: 5_000, abortSignal: controller.signal }),
    (error: unknown) => error instanceof AlpacaworkError && error.code === 'aborted' &&
      error.operation === 'automations.runs.wait',
  );
});

test('external tasks.request reopens a task awaiting review or with an open user question', { timeout: 60_000 }, async t => {
  const { f, server } = await realServer(t, { configureAgents: true, disablePolling: true });
  const client = new AlpacaworkClient({ server: server.url });
  try {
    const review = await f.task('Awaiting review task', { userRequested: true });
    const reviewSeat = await f.work(review);
    await f.report(reviewSeat, 'done');
    f.end(reviewSeat);
    assert.equal((await client.tasks.get({ taskId: review.id })).task.waitingFor, 'review');
    const reopened = await client.tasks.request({ taskId: review.id, instruction: 'Continue after review' });
    assert.match(reopened.runId, /^R[1-9][0-9]*$/);
    const afterReopen = await client.tasks.get({ taskId: review.id });
    assert.notEqual(afterReopen.task.state, 'waiting');
    assert.equal(afterReopen.task.waitingFor, 'ai');

    const asking = await f.task('Question task', { userRequested: true });
    const seat = await f.work(asking);
    const questionId = await f.ask(seat, 'user');
    f.end(seat);
    assert.equal((await client.tasks.get({ taskId: asking.id })).task.question?.id, questionId);
    const answered = await client.tasks.request({ taskId: asking.id, instruction: 'Use your best judgment' });
    assert.match(answered.runId, /^R[1-9][0-9]*$/);
    const afterAnswer = await client.tasks.get({ taskId: asking.id });
    assert.equal(afterAnswer.task.question, null);
    assert.equal(afterAnswer.task.waitingFor, 'ai');
  } finally {
    await server.close();
  }
});

test('tasks.wait retries transient outages until the deadline and preserves the cause on timeout', async t => {
  const at = '2026-12-15T00:00:00.000Z';
  const settled = {
    id: 'T1', projectId: 'P1', parentId: null, title: 'Task', state: 'done', held: false, waitingFor: null,
    userRequested: false, origin: null, createdAt: at, updatedAt: at, preview: false, owner: null, lastRun: null,
    canRequest: true, report: null, question: null, values: {}, records: [], skills: null,
  };
  let attempts = 0;
  const recovering = await fakeServer(t, (_request, response) => {
    attempts += 1;
    if (attempts === 1) { response.destroy(); return; }
    if (attempts === 2) { problem(response, 503, 'unavailable', 'later'); return; }
    json(response, 200, { task: settled });
  });
  const waited = await new AlpacaworkClient({ server: recovering.url }).tasks.wait({ taskId: 'T1' }, { timeoutMs: 5_000 });
  assert.equal(waited.task.id, 'T1');
  assert.equal(attempts, 3);

  const down = await fakeServer(t, (_request, response) => {
    problem(response, 503, 'unavailable', 'later');
  });
  await assert.rejects(
    new AlpacaworkClient({ server: down.url }).tasks.wait({ taskId: 'T1' }, { timeoutMs: 40 }),
    (error: unknown) => error instanceof AlpacaworkError && error.code === 'timeout' &&
      error.operation === 'tasks.wait' && error.cause instanceof AlpacaworkError && error.cause.code === 'temporary',
  );
  assert.ok(down.requests.length >= 2);
});

test('a hook status that disagrees with duplicate is unknown_result', async t => {
  for (const [status, duplicate] of [[AUTOMATION_HOOK_STATUS.received, true], [AUTOMATION_HOOK_STATUS.duplicate, false]] as const) {
    const g = await fakeServer(t, (_request, response) => json(response, status, { ...receipt, duplicate }));
    await assert.rejects(sendHook({ url: `${g.url}/hooks/${'f'.repeat(43)}`, key: 'k', data: {} }),
      (error: unknown) => error instanceof AlpacaworkError && error.code === 'unknown_result' &&
        (error.detail as { reason?: string } | null)?.reason === 'invalid_answer');
  }
});

test('redirects are never followed (invalid) and plain http is refused outside loopback (TypeError)', async t => {
  const target = await fakeServer(t, (_request, response) => { response.end('followed'); });
  const g = await fakeServer(t, (request, response) => {
    if (request.url.pathname === '/api/runtime/recovery') return json(response, 200, identity);
    response.writeHead(302, { location: target.url + '/api/commands/automation/signal' });
    response.end();
  });
  await assert.rejects(new AlpacaworkClient({ server: g.url }).automations.signal({ automationId: 'A1' }),
    (error: unknown) => error instanceof AlpacaworkError && error.code === 'invalid' &&
      (error.detail as { reason?: string; status?: number } | null)?.reason === 'redirected' &&
      (error.detail as { status?: number } | null)?.status === 302);
  assert.equal(target.requests.length, 0);
  assert.throws(() => new AlpacaworkClient({ server: 'http://example.com' }), TypeError);
  assert.throws(() => new AlpacaworkClient({ server: 'http://127.example.com' }), TypeError);
  assert.throws(() => new AlpacaworkClient({ server: 'http://127.0.0.1:4317/path' }), TypeError);
  await assert.rejects(sendHook({ url: `http://example.com/hooks/${'a'.repeat(43)}`, key: 'k', data: {} }, {
    fetch: async () => { throw new Error('a non-loopback http URL must not be sent'); },
  }), TypeError);
});

test('a hook resend after a lost answer keeps the key and becomes unknown_result on 204', async t => {
  const counts = new Map<string, number>();
  const g = await fakeServer(t, (request, response) => {
    const count = (counts.get(request.url.pathname) ?? 0) + 1;
    counts.set(request.url.pathname, count);
    if (count === 1) { response.destroy(); return; }
    json(response, 202, receipt);
  });
  const url = `${g.url}/hooks/${'a'.repeat(43)}`;
  const delivered = await sendHook({ url, key: 'k', data: { a: 1 } });
  assert.equal(delivered.automationEnabled, true);
  const requests = g.requests.filter(row => row.url.pathname === url.slice(g.url.length));
  assert.equal(requests.length, 2);
  assert.equal(requests[0]!.headers['idempotency-key'], 'k');
  assert.equal(requests[1]!.headers['idempotency-key'], 'k');
  assert.equal(requests[0]!.body, requests[1]!.body);

  const disabledCounts = new Map<string, number>();
  const disabled = await fakeServer(t, (request, response) => {
    const count = (disabledCounts.get(request.url.pathname) ?? 0) + 1;
    disabledCounts.set(request.url.pathname, count);
    if (count === 1) { response.destroy(); return; }
    response.writeHead(204);
    response.end();
  });
  await assert.rejects(sendHook({ url: `${disabled.url}/hooks/${'b'.repeat(43)}`, key: 'k', data: {} }),
    (error: unknown) => error instanceof AlpacaworkError && error.code === 'unknown_result');
});

test('a hook maps 408 and 429 to temporary errors', async t => {
  for (const status of [408, 429]) {
    const g = await fakeServer(t, (_request, response) => {
      response.writeHead(status);
      response.end();
    });
    await assert.rejects(sendHook({ url: `${g.url}/hooks/${'c'.repeat(43)}`, key: 'k', data: {} }),
      (error: unknown) => error instanceof AlpacaworkError && error.code === 'temporary' &&
        (error.detail as { status?: number } | null)?.status === status);
  }
});

test('the package has no runtime dependency and exposes only the public values', async () => {
  const packageJson = JSON.parse(readFileSync(join(root, 'packages/alpacawork-sdk/package.json'), 'utf8')) as {
    dependencies?: unknown; files?: string[]; exports?: Record<string, unknown>; version?: string;
  };
  assert.equal(packageJson.dependencies, undefined);
  assert.deepEqual(packageJson.files, ['dist']);
  assert.deepEqual(Object.keys(packageJson.exports ?? {}), ['.']);
  assert.match(packageJson.version ?? '', /^\d+\.\d+\.\d+-beta\.\d+$/);
  const exported = await import('../packages/alpacawork-sdk/dist/index.js');
  assert.deepEqual(Object.keys(exported).sort(), ['AlpacaworkClient', 'AlpacaworkError', 'sendHook']);
  for (const file of readdirSync(join(root, 'packages/alpacawork-sdk/dist')).filter(name => /\.(?:js|d\.ts)$/.test(name))) {
    const source = readFileSync(join(root, 'packages/alpacawork-sdk/dist', file), 'utf8');
    for (const match of source.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)) {
      const specifier = match[1]!;
      assert.ok(specifier.startsWith('./') || specifier.startsWith('../'),
        `${file} imports ${specifier} from outside the package`);
      assert.ok(specifier.endsWith('.js'), `${file} imports ${specifier} without a .js extension`);
    }
  }
});
