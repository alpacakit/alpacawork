import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectHttpRoutes } from '@alpacakit/channels/http';
import { AUTOMATION_HOOK_KEY_HEADER, AUTOMATION_HOOK_PATH, AUTOMATION_HOOK_STATUS } from '@alpacawork/contract/automation-hook';
import { automationInputResultSchema, automationSignalResultSchema } from '@alpacawork/contract/automation';
import {
  JSON_INPUT_DEPTH, JSON_VALUE_DEPTH, automationEventSchema, automationOperations, automationPreviewOperationSchema, automationProgramEventInput, automationProgramInputs, jsonInput, jsonRecord, jsonValue,
} from '@alpacawork/contract/automation-program';
import { commandCatalog } from '@alpacawork/contract/commands';
import { AlpacaworkClient, AlpacaworkError, sendHook } from '../packages/alpacawork-sdk/src/index.ts';
import { automationResponseShapes, automationShapes }
  from '../packages/alpacawork-sdk/src/contract.generated.ts';
import { hasAnswerShape } from '../packages/alpacawork-sdk/src/project.ts';
import { render } from '../packages/alpacawork-sdk/scripts/generate.ts';
import { automationCommands, type AutomationOperation } from '../packages/alpacawork-sdk/scripts/surface.ts';

// Tests target fake in-memory fetches, not the parent workspace; clear inherited agent marks for a deterministic baseline.
for (const key of ['ALPACAWORK_RUN', 'ALPACAWORK_RUN_TOKEN', 'ALPACAWORK_PROGRAM_TOKEN', 'ALPACAWORK_PROGRAM_RESTORE_ID']) {
  delete process.env[key];
}

const root = process.cwd();
const at = '2026-12-13T00:00:00.000Z';
const digest = 'a'.repeat(64);
const project = 'P1' as const;

const version = {
  digest, contractVersion: 3, savedAt: at, savedBy: null,
  files: [{ path: 'main.ts', bytes: 10 }],
  facts: {
    when: { on: [{ event: 'signal', before: false, where: {} }], filter: null },
    limits: { perDay: 10, cooldownMinutes: 0, waitForPrevious: true, until: null, timeoutMinutes: 10, valueWithinSeconds: 30,
      aiCallsPerDay: 20, tasksPerRun: 0, timezone: 'UTC' },
    ai: [], outside: [], directNetwork: false, coordinator: false,
  },
  docs: { run: { summary: 'Run', body: '', params: [], returns: null, throws: [] }, condition: null },
  parts: [], outsideEffects: [], sourceRequest: null, missingDestinations: [],
  preview: null,
} as const;

const view = {
  id: 'A1', project, name: 'Synthetic', hash: digest,
  editApproval: {
    setting: null,
    effective: 'manual',
    source: { kind: 'global' },
    inherited: { value: 'manual', source: { kind: 'global' } },
  },
  editStatus: { state: 'applied', by: 'person' },
  enabled: true, disabledReason: null,
  latest: version, live: version, lastEnabled: { digest: version.digest, docs: version.docs }, awaitingEnable: false, everEnabled: true, needsBeforeEnable: false, folderProjects: [], nextAt: null,
  day: { arrivals: 0, done: 0, failed: 0, skipped: 0, tasks: 0 },
  week: { matched: 0, started: 0, done: 0, skipped: 0, failed: 0, stopped: 0, busiestDay: 0, skippedBy: [], operations: [] },
  stats: null, hook: { exists: false }, pendingSignal: null,
  lastRun: { number: 1, state: 'done', at, lastAt: at, httpStatus: 202,
    tasks: [{ id: 'T1', title: 'Task' }], event: { ref: 'r1', manual: false, kind: 'signal', action: null } },
  attention: [], results: { choice: 'urgent', unread: 0, latest: null }, failureDetails: null,
} as const;

const entry = {
  id: 'A1', project, name: 'Synthetic', hash: digest,
  enabled: true, disabledReason: null,
  awaitingEnable: false, everEnabled: true, needsBeforeEnable: false, nextAt: null, day: view.day, stats: null, hook: { exists: false },
  pendingSignal: null, attention: [], results: { choice: 'urgent', unread: 0, latest: null },
  latest: { when: version.facts.when, timezone: 'UTC', hasTasks: false, hasAi: false, hasDestinations: false, hasCondition: false },
  live: null,
  lastRun: { number: 1, state: 'done', at, lastAt: at, httpStatus: 202, tasks: [{ id: 'T1', title: 'Task' }] },
  recent: { by: 'run', marks: ['result'], running: false, asked: [] },
  week: { operations: [] },
} as const;

const run = {
  number: 1, version: 2, digest, activationRevision: 1,
  event: { ref: 'r1', manual: false, kind: 'signal', action: null },
  startedBy: null, mode: 'live', state: 'done', phase: null, at, lastAt: at, startedAt: at, phaseStartedAt: at, runStartedAt: at,
  triggerTask: null, recoveredAt: null, passed: null,
  finishedAt: at, count: 1, reasonKind: null, reason: null, condition: { run: true, reason: 'Accepted' },
  summary: 'Done', report: null, notify: false, delivery: null, error: null, operations: [], output: [],
} as const;

const { report: _report, output: _output, operations: _operations, ...runSummary } = run;
const summary = {
  ...runSummary, tasks: [{ id: 'T1', title: 'Task', state: 'done' }], httpStatus: 202, automationId: 'A1',
} as const;

const signal = {
  automation: { id: 'A1', project }, receipt: { id: randomUUID(), at, runNumber: 1, status: 'accepted', reasonKind: null }, duplicate: false,
} as const;

const sdkRun = {
  id: 'R1', actualRunId: 'R1', taskId: 'T1', state: 'succeeded', reason: null,
  agent: 'claude', model: 'sonnet', effort: 'high', startedAt: at, endedAt: at, preview: false,
} as const;

const sdkRunDetail = {
  ...sdkRun, automation: null, reply: 'Done', replyStatus: 'present',
} as const;

const sdkTask = {
  id: 'T1', projectId: project, parentId: null, title: 'Task', state: 'done', held: false,
  waitingFor: null, userRequested: false, origin: null, createdAt: at, updatedAt: at, preview: false,
} as const;

const sdkTaskDetail = {
  ...sdkTask,
  owner: { agent: 'claude', model: 'sonnet', effort: 'high' },
  lastRun: sdkRun,
  canRequest: true,
  report: { at, title: 'Finished', description: 'All checks passed.' },
  question: null,
  values: { goal: 'Verify SDK contract' },
  records: [{ at, event: 'report', action: 'done', by: { kind: 'ai', role: 'owner', taskId: 'T1' }, title: 'Finished', description: 'All checks passed.', truncated: false }],
  skills: { names: ['alpacawork'], complete: true },
} as const;

type ParsedCommand = { path: string; method: string; output: { parse(value: unknown): unknown } };
const commands = new Map<string, ParsedCommand>(commandCatalog.commands.map(row => [row.id, row as unknown as ParsedCommand]));
function command(operation: AutomationOperation): ParsedCommand {
  const found = commands.get(automationCommands[operation]);
  assert.ok(found, 'The server no longer registers ' + automationCommands[operation]);
  return found;
}

const responses: Record<AutomationOperation, unknown> = {
  list: command('list').output.parse({ automations: [entry], aiLimit: null }),
  get: command('get').output.parse({ automation: view }),
  signal: automationSignalResultSchema.parse(signal),
  runList: command('runList').output.parse({ runs: [summary], nextCursor: null }),
  runGet: command('runGet').output.parse({ run, event: null, tasks: summary.tasks, newer: 2, older: null }),
  runStop: command('runStop').output.parse({ automation: { id: 'A1', project }, run }),
  coordinatorGetContext: command('coordinatorGetContext').output.parse({
    memo: { text: 'Focus on T1', updatedAt: at },
    messages: [{ at, text: 'Next step' }],
    truncated: false,
  }),
  automationOperate: command('automationOperate').output.parse({ ok: true }),
  taskCreate: command('taskCreate').output.parse({ taskId: 'T1', preview: false }),
  taskRequest: command('taskRequest').output.parse({ taskId: 'T1', runId: 'R1', preview: false }),
  taskCreateAndRequest: command('taskCreateAndRequest').output.parse({ taskId: 'T1', runId: 'R1', preview: false }),
  taskStop: command('taskStop').output.parse({ taskId: 'T1', preview: false }),
  taskComment: command('taskComment').output.parse({ taskId: 'T1', at, preview: false }),
  taskAnswer: command('taskAnswer').output.parse({ taskId: 'T1' }),
  taskGet: command('taskGet').output.parse({ task: sdkTaskDetail }),
  taskList: command('taskList').output.parse({ tasks: [sdkTask], nextCursor: null }),
  runGetById: command('runGetById').output.parse({ run: sdkRunDetail }),
  settingsGet: command('settingsGet').output.parse({ timezone: 'Asia/Tokyo', language: 'ja' }),
  settingsSet: command('settingsSet').output.parse({ timezone: 'UTC', language: 'ja', preview: false }),
};

function responseFor(path: string): unknown {
  for (const operation of Object.keys(automationCommands) as AutomationOperation[]) {
    if (command(operation).path === path) return responses[operation];
  }
  assert.fail('No registered command matches ' + path);
}

interface Captured { url: URL; method: string; headers: Headers; body: string | undefined }

function fakeFetch(answer: (request: Captured) => Response) {
  const requests: Captured[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const options = (init ?? {}) as RequestInit;
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const request = { url, method: options.method ?? 'GET', headers: new Headers(options.headers),
      body: typeof options.body === 'string' ? options.body : undefined };
    requests.push(request);
    return answer(request);
  };
  return { fetch, requests };
}

type ParsedRoute = { method: string; path: string;
  input: { parseQuery: (query: Record<string, string | string[]>) => unknown; parse: (value: unknown) => unknown } };
const routes: ParsedRoute[] = [];
collectHttpRoutes(commandCatalog.tree).forEach(route => { routes.push(route as unknown as ParsedRoute); });

function queryMap(params: URLSearchParams): Record<string, string | string[]> {
  const map: Record<string, string[]> = {};
  for (const [key, value] of params) (map[key] ??= []).push(value);
  return map;
}

function checkRequest(request: Captured, operation: AutomationOperation, expected: Record<string, unknown>) {
  const definition = command(operation);
  assert.equal(request.method, definition.method);
  assert.equal(request.url.pathname, definition.path);
  const route = routes.find(row => row.method === definition.method && `/api${row.path}` === definition.path);
  assert.ok(route, `No registered route for ${request.method} ${request.url.pathname}`);
  const parsed = request.method === 'GET'
    ? route.input.parseQuery(queryMap(request.url.searchParams))
    : route.input.parse(JSON.parse(request.body ?? 'null'));
  assert.deepEqual(parsed, expected);
}

function writeHeaders(request: Captured, expectedOpId?: string) {
  assert.equal(request.headers.get('content-type'), 'application/json');
  if (expectedOpId) {
    assert.equal(request.headers.get('x-alpacawork-op-id'), expectedOpId);
  } else {
    assert.match(request.headers.get('x-alpacawork-op-id') ?? '', /^[0-9a-f-]{36}$/);
  }
  assert.equal(request.headers.get('x-alpacawork-restore-id'), 'initial');
  assert.equal(request.headers.get('x-alpacawork-client'), null);
}

test('the generated SDK contract is current', () => {
  const file = readFileSync(join(root, 'packages/alpacawork-sdk/src/contract.generated.ts'), 'utf8');
  assert.equal(file, render(),
    'The generated SDK contract is stale. Run `pnpm --filter @alpacakit/alpacawork-sdk generate` and commit the diff.');
  assert.doesNotMatch(file, /[ \t]+$/m, 'The generated SDK contract must not have trailing whitespace.');
  for (const operation of Object.keys(automationCommands) as AutomationOperation[]) {
    const shapeName = automationResponseShapes[operation];
    assert.equal(typeof shapeName, 'string', 'No generated result type for ' + operation);
    assert.ok(shapeName in automationShapes, 'The result shape of ' + operation + ' is not generated: ' + shapeName);
  }
});

test('the generated answer shapes keep the registered field types', () => {
  for (const operation of Object.keys(automationCommands) as AutomationOperation[]) {
    assert.equal(hasAnswerShape(automationResponseShapes[operation], responses[operation]), true,
      'The generated shape of ' + operation + ' rejects a registered answer');
  }
  const rejected = (operation: AutomationOperation, change: (body: any) => void) => {
    const body = structuredClone(responses[operation]) as any;
    change(body);
    assert.throws(() => command(operation).output.parse(body),
      'The registration accepted the changed answer for ' + operation);
    assert.equal(hasAnswerShape(automationResponseShapes[operation], body), false,
      'The generated shape accepted a changed answer the registration rejects for ' + operation);
  };
  rejected('list', body => { body.automations[0].disabledReason = {}; });
  rejected('get', body => { body.automation.nextAt = 5; });
  rejected('signal', body => { body.duplicate = null; });
  rejected('signal', body => { body.receipt.reasonKind = 'daily_limit'; });
  rejected('runList', body => { body.nextCursor = 5; });
  rejected('runGet', body => { body.event = {}; });
  rejected('runStop', body => { body.run.state = null; });
  rejected('coordinatorGetContext', body => { body.truncated = null; });
  rejected('settingsGet', body => { body.language = 'xx'; });
  rejected('taskCreate', body => { body.preview = null; });
  rejected('taskRequest', body => { body.runId = 1; });
  rejected('taskCreateAndRequest', body => { body.taskId = null; });
  rejected('taskStop', body => { body.taskId = 42; });
  rejected('taskComment', body => { body.at = null; });
  rejected('taskAnswer', body => { body.taskId = 9; });
  rejected('taskGet', body => { body.task.values = []; });
  rejected('taskList', body => { body.nextCursor = 123; });
  rejected('runGetById', body => { body.run.replyStatus = 'unknown'; });
  rejected('runGetById', body => { body.run.replyStatus = 'missing'; });
});

test('contract JSON values bound user values but not wrappers and records', () => {
  const nested = (depth: number) => {
    let value: unknown = 1;
    for (let index = 0; index < depth; index++) value = [value];
    return value;
  };
  const atLimit = nested(JSON_VALUE_DEPTH);
  const overLimit = nested(JSON_VALUE_DEPTH + 1);
  const veryDeep = nested(5000);
  assert.equal(jsonValue.safeParse(atLimit).success, true);
  assert.equal(jsonValue.safeParse(overLimit).success, false);
  assert.equal(jsonValue.safeParse(veryDeep).success, false);
  assert.equal(JSON_INPUT_DEPTH, JSON_VALUE_DEPTH * 2);
  assert.equal(jsonInput.safeParse(nested(JSON_INPUT_DEPTH)).success, true);
  assert.equal(jsonInput.safeParse(nested(JSON_INPUT_DEPTH + 1)).success, false);
  assert.equal(jsonRecord.safeParse(veryDeep).success, true);
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  assert.equal(jsonValue.safeParse(cycle).success, false);
  assert.equal(jsonRecord.safeParse(cycle).success, false);
  const symbolKey = { [Symbol('key')]: 1 };
  const symbolArray = Object.assign([1], { [Symbol('key')]: 1 });
  const extraArray = Object.assign([1], { extra: 1 });
  for (const schema of [jsonValue, jsonRecord]) {
    assert.equal(schema.safeParse(symbolKey).success, false);
    assert.equal(schema.safeParse(symbolArray).success, false);
    assert.equal(schema.safeParse(extraArray).success, false);
  }
  const taskRequest = automationOperations['tasks.request'].input;
  const comparativeRequest = automationOperations['tasks.createAndRequest'].input;
  const coordinatorRun = automationOperations['coordinator.run'].input;
  const sendDestination = automationOperations['destinations.send'].input;
  assert.equal(taskRequest.safeParse({ taskId: 'T1', instruction: 'Run', data: atLimit }).success, true);
  assert.equal(taskRequest.safeParse({ taskId: 'T1', instruction: 'Run', data: overLimit }).success, false);
  assert.equal(comparativeRequest.safeParse({ title: 'Task', instruction: 'Run', data: atLimit }).success, true);
  assert.equal(comparativeRequest.safeParse({ title: 'Task', instruction: 'Run', data: overLimit }).success, false);
  assert.equal(coordinatorRun.safeParse({ prompt: 'Plan', data: atLimit }).success, true);
  assert.equal(coordinatorRun.safeParse({ prompt: 'Plan', data: overLimit }).success, false);
  assert.equal(sendDestination.safeParse({ to: 'alerts', body: atLimit }).success, true);
  assert.equal(sendDestination.safeParse({ to: 'alerts', body: overLimit }).success, false);
  const operate = automationProgramInputs.operate;
  assert.equal(operate.safeParse({
    operation: 'tasks.request', input: { taskId: 'T1', instruction: 'Run', data: atLimit },
  }).success, true);
  assert.equal(operate.safeParse({
    operation: 'tasks.request', input: { taskId: 'T1', instruction: 'Run', data: overLimit },
  }).success, true);
  assert.equal(operate.safeParse({
    operation: 'tasks.request', input: { taskId: 'T1', instruction: 'Run', data: veryDeep },
  }).success, false);
  const operation = {
    name: 'coordinator.run', target: null, input: { prompt: 'Plan', data: overLimit }, replaced: false,
    result: { nested: overLimit }, code: null, usage: null, outcome: 'done',
  };
  assert.equal(automationPreviewOperationSchema.safeParse(operation).success, true);
  assert.equal(automationInputResultSchema.safeParse({ automation: null, run: null, data: overLimit }).success, true);
  const signalEvent = (data: unknown) => {
    const at = '2026-12-17T00:00:00.000Z';
    return {
      kind: 'signal', ref: 'synthetic-1', at, manual: true, count: 1, firstAt: at, lastAt: at,
      items: [{ at, by: { kind: 'user' }, key: null, data }],
    };
  };
  assert.equal(automationProgramEventInput.safeParse({ syntheticEvent: signalEvent(atLimit) }).success, true);
  assert.equal(automationProgramEventInput.safeParse({ syntheticEvent: signalEvent(overLimit) }).success, false);
  assert.equal(automationProgramEventInput.safeParse({ syntheticEvent: signalEvent(veryDeep) }).success, false);
  assert.equal(automationEventSchema.safeParse(signalEvent(overLimit)).success, true);
});

test('the direct requests parse against the registered contract routes', async () => {
  const { fetch, requests } = fakeFetch(request => {
    if (request.url.pathname === '/api/runtime/recovery') return Response.json({ protocol: 2, restoreId: 'initial' });
    return Response.json(responseFor(request.url.pathname));
  });
  const client = new AlpacaworkClient({ server: 'http://127.0.0.1:4317', fetch });
  const list = await client.automations.list();
  assert.deepEqual(Object.keys(list.automations[0]!).sort(), [
    'awaitingEnable', 'disabledReason', 'enabled', 'everEnabled', 'hook', 'id', 'lastRun', 'latest', 'live', 'name',
    'nextAt', 'pendingSignal', 'project',
  ]);
  await client.automations.list({ projectId: project });
  const got = await client.automations.get({ automationId: 'A1' });
  assert.deepEqual(Object.keys(got.automation).sort(), [
    'awaitingEnable', 'disabledReason', 'enabled', 'everEnabled', 'hook', 'id', 'lastRun', 'latest', 'live', 'name',
    'nextAt', 'pendingSignal', 'project',
  ]);
  assert.deepEqual(Object.keys(got.automation.latest).sort(), ['digest', 'facts', 'savedAt']);
  assert.equal(got.automation.id, 'A1');
  assert.equal(got.automation.latest.facts.limits.perDay, 10);
  const first = await client.automations.signal({ automationId: 'A1' });
  assert.equal(first.duplicate, false);
  await client.automations.signal({ automationId: 'A1', data: { status: 'failed' }, key: 'build-1' }, { opId: 'sig-op-1' });
  await client.automations.runs.list();
  await client.automations.runs.list({ automationId: 'A1', taskId: 'T1', projectId: project, limit: 20, cursor: 'abc' });
  await client.automations.runs.get({ automationId: 'A1', runNumber: 1 });
  await client.automations.runs.stop({ automationId: 'A1', runNumber: 1, expectedRunVersion: 2 });
  const coordinatorContext = await client.coordinator.getContext();
  assert.equal(coordinatorContext.memo?.text, 'Focus on T1');
  assert.equal(coordinatorContext.truncated, false);

  const created = await client.tasks.create({ projectId: project, title: 'New task', awaitReview: true }, { opId: 'create-op' });
  assert.equal(created.taskId, 'T1');
  await client.tasks.request({
    taskId: 'T1', instruction: 'Run checks', data: { pr: 42 }, ai: { agent: 'claude', model: 'sonnet', effort: 'high' },
  });
  await client.tasks.createAndRequest({
    projectId: project, title: 'Combined', instruction: 'Do work', ai: [{ agent: 'claude' }, { agent: 'codex' }],
  }, { opId: 'car-op' });
  await client.tasks.stop({ taskId: 'T1' });
  await client.tasks.comment({ taskId: 'T1', title: 'Note', description: 'Details' });
  await client.tasks.answer({ questionId: 'Q1', answer: 'Proceed' }, { opId: 'ans-op' });
  const taskDetail = await client.tasks.get({ taskId: 'T1' });
  assert.equal(taskDetail.task.id, 'T1');
  await client.tasks.list({ projectId: project, automationId: 'A1', title: 'Task', state: ['doing', 'waiting'], since: at, limit: 10, cursor: 'abc' });
  const waited = await client.tasks.wait({ taskId: 'T1' }, { timeoutMs: 5_000 });
  assert.equal(waited.task.waitingFor, null);
  const runDetail = await client.runs.get({ runId: 'R1' });
  assert.equal(runDetail.run.replyStatus, 'present');
  assert.deepEqual(await client.settings.get(), { timezone: 'Asia/Tokyo', language: 'ja' });
  await client.settings.set({ timezone: 'UTC' }, { opId: 'set-op' });

  const calls = requests.filter(request => request.url.pathname !== '/api/runtime/recovery');
  assert.equal(calls.length, 22);
  checkRequest(calls[20]!, 'settingsGet', {});
  checkRequest(calls[21]!, 'settingsSet', { timezone: 'UTC' });
  writeHeaders(calls[21]!, 'set-op');
  checkRequest(calls[0]!, 'list', {});
  checkRequest(calls[1]!, 'list', { under: project });
  checkRequest(calls[2]!, 'get', { automation: 'A1' });
  checkRequest(calls[3]!, 'signal', { automation: 'A1' });
  checkRequest(calls[4]!, 'signal', { automation: 'A1', data: { status: 'failed' }, key: 'build-1' });
  writeHeaders(calls[4]!, 'sig-op-1');
  checkRequest(calls[5]!, 'runList', {});
  checkRequest(calls[6]!, 'runList', { automation: 'A1', task: 'T1', under: project, limit: 20, cursor: 'abc' });
  checkRequest(calls[7]!, 'runGet', { automation: 'A1', number: 1 });
  checkRequest(calls[8]!, 'runStop', { automation: 'A1', number: 1, expectedRunVersion: 2 });
  checkRequest(calls[9]!, 'coordinatorGetContext', {});
  checkRequest(calls[10]!, 'taskCreate', { projectId: project, title: 'New task', awaitReview: true });
  writeHeaders(calls[10]!, 'create-op');
  checkRequest(calls[11]!, 'taskRequest', {
    taskId: 'T1', instruction: 'Run checks', data: { pr: 42 }, ai: { agent: 'claude', model: 'sonnet', effort: 'high' },
  });
  checkRequest(calls[12]!, 'taskCreateAndRequest', {
    projectId: project, title: 'Combined', instruction: 'Do work', ai: [{ agent: 'claude' }, { agent: 'codex' }],
  });
  writeHeaders(calls[12]!, 'car-op');
  checkRequest(calls[13]!, 'taskStop', { taskId: 'T1' });
  checkRequest(calls[14]!, 'taskComment', { taskId: 'T1', title: 'Note', description: 'Details' });
  checkRequest(calls[15]!, 'taskAnswer', { questionId: 'Q1', answer: 'Proceed' });
  writeHeaders(calls[15]!, 'ans-op');
  checkRequest(calls[16]!, 'taskGet', { taskId: 'T1' });
  checkRequest(calls[17]!, 'taskList', {
    projectId: project, automationId: 'A1', title: 'Task', state: ['doing', 'waiting'], since: at, limit: 10, cursor: 'abc',
  });
  checkRequest(calls[18]!, 'taskGet', { taskId: 'T1' });
  checkRequest(calls[19]!, 'runGetById', { runId: 'R1' });
  for (const request of calls.filter(request => request.method === 'POST' && !['sig-op-1', 'create-op', 'car-op', 'ans-op', 'set-op'].includes(request.headers.get('x-alpacawork-op-id') ?? ''))) {
    writeHeaders(request);
  }
});

test('optional input fields with undefined are omitted from requests', async () => {
  const { fetch, requests } = fakeFetch(() => Response.json(responses.runList));
  const client = new AlpacaworkClient({ server: 'http://127.0.0.1:4317', fetch });
  const cursor: string | undefined = undefined;
  const projectId: string | undefined = undefined;
  await client.automations.runs.list({ projectId, cursor });
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url.search, '');
  checkRequest(requests[0]!, 'runList', {});
});

test('sendHook sends exactly the shared hook request and maps its answers', async () => {
  const url = `http://127.0.0.1:4317/hooks/${'a'.repeat(43)}`;
  const { fetch, requests } = fakeFetch(request => {
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.get('content-type'), 'application/json');
    assert.equal(request.headers.get('idempotency-key'), 'run-1');
    assert.equal(request.headers.get('x-alpacawork-op-id'), null);
    assert.equal(request.headers.get('x-alpacawork-restore-id'), null);
    assert.deepEqual(JSON.parse(request.body!), { status: 'failed' });
    return Response.json(responses.signal, { status: AUTOMATION_HOOK_STATUS.received });
  });
  const delivered = await sendHook({ url, key: 'run-1', data: { status: 'failed' } }, { fetch });
  assert.equal(delivered.automationEnabled, true);
  if (delivered.automationEnabled) assert.equal(delivered.result.receipt.status, 'accepted');
  assert.equal(requests.length, 1);
  assert.match(requests[0]!.url.pathname, AUTOMATION_HOOK_PATH);
  assert.equal(AUTOMATION_HOOK_KEY_HEADER, 'Idempotency-Key');

  const disabled = await sendHook({ url, key: 'run-1', data: {} }, {
    fetch: async () => new Response(null, { status: AUTOMATION_HOOK_STATUS.disabled }),
  });
  assert.deepEqual(disabled, { automationEnabled: false, result: null });

  const replay = await sendHook({ url, key: 'run-1', data: {} }, {
    fetch: async () => Response.json({ ...(responses.signal as Record<string, unknown>), duplicate: true },
      { status: AUTOMATION_HOOK_STATUS.duplicate }),
  });
  assert.equal(replay.automationEnabled, true);
  if (replay.automationEnabled) assert.equal(replay.result.duplicate, true);

  let called = false;
  await assert.rejects(sendHook({ url: 'http://127.0.0.1:4317/hooks/short', key: 'k', data: {} }, {
    fetch: async () => { called = true; return new Response(null, { status: AUTOMATION_HOOK_STATUS.disabled }); },
  }), TypeError);
  await assert.rejects(sendHook({ url, key: 'line\nbreak', data: {} }, {
    fetch: async () => { called = true; return new Response(null, { status: AUTOMATION_HOOK_STATUS.disabled }); },
  }), (error: unknown) => error instanceof AlpacaworkError && error.code === 'invalid' && error.operation === 'sendHook');
  assert.equal(called, false);
});
