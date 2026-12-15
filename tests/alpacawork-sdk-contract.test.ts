import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectHttpRoutes } from '@alpacakit/channels/http';
import { AUTOMATION_HOOK_KEY_HEADER, AUTOMATION_HOOK_PATH, AUTOMATION_HOOK_STATUS } from '@alpacawork/contract/automation-hook';
import { automationSignalResultSchema } from '@alpacawork/contract/automation';
import { commandCatalog } from '@alpacawork/contract/commands';
import { AlpacaworkClient, sendHook } from '../packages/alpacawork-sdk/src/index.ts';
import { automationResponseShapes, automationShapes }
  from '../packages/alpacawork-sdk/src/contract.generated.ts';
import { hasAnswerShape } from '../packages/alpacawork-sdk/src/project.ts';
import { render } from '../packages/alpacawork-sdk/scripts/generate.ts';
import { automationCommands, type AutomationOperation } from '../packages/alpacawork-sdk/scripts/surface.ts';

const root = process.cwd();
const at = '2026-12-13T00:00:00.000Z';
const digest = 'a'.repeat(64);
const project = 'P1' as const;

const version = {
  digest, contractVersion: 2, savedAt: at, savedBy: null,
  files: [{ path: 'main.ts', bytes: 10 }],
  facts: {
    when: { event: 'signal', where: null, textKey: 'trigger.signal', filter: null },
    limits: { perDay: 10, cooldownMinutes: 0, waitForPrevious: true, until: null, timeoutMinutes: 10,
      aiCallsPerDay: 20, tasksPerRun: 0, timezone: 'UTC' },
    ai: [], outside: [], directNetwork: false, coordinator: false,
  },
  docs: { run: { summary: 'Run', body: '', params: [], returns: null, throws: [] }, trigger: null },
  parts: [], outsideEffects: [], sourceRequest: null, missingDestinations: [],
  review: { state: 'ok', findings: [], summary: '', reasonKind: null, model: null, at, acknowledged: null },
  preview: null,
} as const;

const view = {
  builtin: null, id: 'A1', project, name: 'Synthetic', hash: digest, enabled: true, disabledReason: null,
  latest: version, live: version, awaitingEnable: false, everEnabled: true, nextAt: null,
  day: { arrivals: 0, done: 0, failed: 0, skipped: 0, tasks: 0 },
  week: { matched: 0, started: 0, done: 0, skipped: 0, failed: 0, stopped: 0, busiestDay: 0, skippedBy: [], operations: [] },
  stats: null, hook: { exists: false }, pendingSignal: null,
  lastRun: { number: 1, state: 'done', at, lastAt: at, httpStatus: 202,
    tasks: [{ id: 'T1', title: 'Task' }], event: { ref: 'r1', manual: false, kind: 'signal' } },
  attention: [], failureDetails: null,
} as const;

const entry = {
  builtin: null, id: 'A1', project, name: 'Synthetic', hash: digest, enabled: true, disabledReason: null,
  awaitingEnable: false, everEnabled: true, nextAt: null, day: view.day, stats: null, hook: { exists: false },
  pendingSignal: null, attention: [],
  latest: { when: version.facts.when, timezone: 'UTC', hasTasks: false, hasAi: false, hasDestinations: false, hasCondition: false },
  live: null,
  lastRun: { number: 1, state: 'done', at, lastAt: at, httpStatus: 202, tasks: [{ id: 'T1', title: 'Task' }] },
  week: { operations: [] },
} as const;

const run = {
  number: 1, version: 2, digest, activationRevision: 1,
  event: { ref: 'r1', manual: false, kind: 'signal' },
  mode: 'live', state: 'done', phase: null, at, lastAt: at, startedAt: at, phaseStartedAt: at, runStartedAt: at,
  finishedAt: at, count: 1, reasonKind: null, reason: null, trigger: { run: true, reason: 'Accepted' },
  summary: 'Done', report: null, notify: false, error: null, operations: [], output: [],
} as const;

const { report: _report, output: _output, operations: _operations, ...runSummary } = run;
const summary = {
  ...runSummary, tasks: [{ id: 'T1', title: 'Task', state: 'done' }], httpStatus: 202, automationId: 'A1',
} as const;

const signal = {
  automation: { id: 'A1', project }, receipt: { id: randomUUID(), at, status: 'accepted', reasonKind: null }, duplicate: false,
} as const;

type ParsedCommand = { path: string; method: string; output: { parse(value: unknown): unknown } };
const commands = new Map<string, ParsedCommand>(commandCatalog.commands.map(row => [row.id, row as unknown as ParsedCommand]));
function command(operation: AutomationOperation): ParsedCommand {
  const found = commands.get(automationCommands[operation]);
  assert.ok(found, 'The server no longer registers ' + automationCommands[operation]);
  return found;
}

const responses = {
  list: command('list').output.parse({ automations: [entry] }),
  get: command('get').output.parse({ automation: view }),
  signal: automationSignalResultSchema.parse(signal),
  runList: command('runList').output.parse({ runs: [summary], nextCursor: null }),
  runGet: command('runGet').output.parse({ run, event: null }),
  runStop: command('runStop').output.parse({ automation: { id: 'A1', project }, run }),
  coordinatorGetContext: command('coordinatorGetContext').output.parse({
    memo: { text: 'Focus on T1', updatedAt: at },
    messages: [{ at, text: 'Next step' }],
    truncated: false,
  }),
} as const;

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
function checkRequest(request: Captured, operation: AutomationOperation, expected: Record<string, unknown>) {
  const definition = command(operation);
  assert.equal(request.method, definition.method);
  assert.equal(request.url.pathname, definition.path);
  const route = routes.find(row => row.method === definition.method && `/api${row.path}` === definition.path);
  assert.ok(route, `No registered route for ${request.method} ${request.url.pathname}`);
  const parsed = request.method === 'GET'
    ? route.input.parseQuery(Object.fromEntries(request.url.searchParams))
    : route.input.parse(JSON.parse(request.body ?? 'null'));
  assert.deepEqual(parsed, expected);
}

function writeHeaders(request: Captured) {
  assert.equal(request.headers.get('content-type'), 'application/json');
  assert.match(request.headers.get('x-alpacawork-op-id') ?? '', /^[0-9a-f-]{36}$/);
  assert.equal(request.headers.get('x-alpacawork-restore-id'), 'initial');
  assert.equal(request.headers.get('x-alpacawork-client'), null);
}

test('the generated SDK contract is current', () => {
  const file = readFileSync(join(root, 'packages/alpacawork-sdk/src/contract.generated.ts'), 'utf8');
  assert.equal(file, render(),
    'The generated SDK contract is stale. Run `pnpm --filter @alpacakit/alpacawork-sdk generate` and commit the diff.');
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
  rejected('runList', body => { body.nextCursor = 5; });
  rejected('runGet', body => { body.event = {}; });
  rejected('runStop', body => { body.run.state = null; });
  rejected('coordinatorGetContext', body => { body.truncated = null; });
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
  await client.automations.list({ under: project });
  const got = await client.automations.get({ automation: 'A1' });
  assert.deepEqual(Object.keys(got.automation).sort(), [
    'awaitingEnable', 'disabledReason', 'enabled', 'everEnabled', 'hook', 'id', 'lastRun', 'latest', 'live', 'name',
    'nextAt', 'pendingSignal', 'project',
  ]);
  assert.deepEqual(Object.keys(got.automation.latest).sort(), ['digest', 'facts', 'savedAt']);
  assert.equal(got.automation.id, 'A1');
  assert.equal(got.automation.latest.facts.limits.perDay, 10);
  const first = await client.automations.signal({ automation: 'A1' });
  assert.equal(first.duplicate, false);
  await client.automations.signal({ automation: 'A1', data: { status: 'failed' }, key: 'build-1' });
  await client.automations.runs.list();
  await client.automations.runs.list({ automation: 'A1', task: 'T1', under: project, limit: 20, cursor: 'abc' });
  await client.automations.runs.get({ automation: 'A1', number: 1 });
  await client.automations.runs.stop({ automation: 'A1', number: 1, expectedRunVersion: 2 });
  const coordinatorContext = await client.coordinator.getContext();
  assert.equal(coordinatorContext.memo?.text, 'Focus on T1');
  assert.equal(coordinatorContext.truncated, false);

  const writes = requests.filter(request => request.url.pathname !== '/api/runtime/recovery');
  assert.equal(writes.length, 10);
  checkRequest(writes[0]!, 'list', {});
  checkRequest(writes[1]!, 'list', { under: project });
  checkRequest(writes[2]!, 'get', { automation: 'A1' });
  checkRequest(writes[3]!, 'signal', { automation: 'A1' });
  checkRequest(writes[4]!, 'signal', { automation: 'A1', data: { status: 'failed' }, key: 'build-1' });
  checkRequest(writes[5]!, 'runList', {});
  checkRequest(writes[6]!, 'runList', { automation: 'A1', task: 'T1', under: project, limit: 20, cursor: 'abc' });
  checkRequest(writes[7]!, 'runGet', { automation: 'A1', number: 1 });
  checkRequest(writes[8]!, 'runStop', { automation: 'A1', number: 1, expectedRunVersion: 2 });
  checkRequest(writes[9]!, 'coordinatorGetContext', {});
  for (const request of writes.filter(request => request.method === 'POST')) writeHeaders(request);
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
  assert.equal(called, false);
});
