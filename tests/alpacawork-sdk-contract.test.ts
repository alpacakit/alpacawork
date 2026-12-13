import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectHttpRoutes } from '@alpacakit/channels/http';
import {
  automationProgramListResultSchema, automationProgramRunReceiptSchema, automationProgramRunsViewSchema,
  automationProgramRunViewSchema, automationProgramViewResultSchema,
} from '@alpacawork/contract/automation-program';
import { AUTOMATION_HOOK_KEY_HEADER, AUTOMATION_HOOK_PATH } from '@alpacawork/contract/automation-hook';
import { automationSignalResultSchema } from '@alpacawork/contract/automation';
import { commandCatalog } from '@alpacawork/contract/commands';
import { AlpacaworkClient, sendHook } from '../packages/alpacawork-sdk/src/index.ts';
import { render } from '../packages/alpacawork-sdk/scripts/generate.ts';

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
    ai: [], outside: [], directNetwork: false,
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

const responses = {
  list: automationProgramListResultSchema.parse({ automations: [entry] }),
  get: automationProgramViewResultSchema.parse({ automation: view }),
  signal: automationSignalResultSchema.parse(signal),
  runList: automationProgramRunsViewSchema.parse({ runs: [summary], nextCursor: null }),
  runGet: automationProgramRunViewSchema.parse({ run, event: null }),
  runStop: automationProgramRunReceiptSchema.parse({ automation: { id: 'A1', project }, run }),
} as const;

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
function checkRequest(request: Captured, expected: Record<string, unknown>) {
  const route = routes.find(row => row.method === request.method && `/api${row.path}` === request.url.pathname);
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
});

test('the direct requests parse against the registered contract routes', async () => {
  const { fetch, requests } = fakeFetch(request => {
    if (request.url.pathname === '/api/runtime/recovery') return Response.json({ protocol: 2, restoreId: 'initial' });
    if (request.url.pathname === '/api/commands/automation/list') return Response.json(responses.list);
    if (request.url.pathname === '/api/commands/automation/get') return Response.json(responses.get);
    if (request.url.pathname === '/api/commands/automation/signal') return Response.json(responses.signal);
    if (request.url.pathname === '/api/commands/automation/run/list') return Response.json(responses.runList);
    if (request.url.pathname === '/api/commands/automation/run/get') return Response.json(responses.runGet);
    return Response.json(responses.runStop);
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

  const commands = requests.filter(request => request.url.pathname !== '/api/runtime/recovery');
  assert.equal(commands.length, 9);
  checkRequest(commands[0]!, {});
  checkRequest(commands[1]!, { under: project });
  checkRequest(commands[2]!, { automation: 'A1' });
  checkRequest(commands[3]!, { automation: 'A1' });
  checkRequest(commands[4]!, { automation: 'A1', data: { status: 'failed' }, key: 'build-1' });
  checkRequest(commands[5]!, {});
  checkRequest(commands[6]!, { automation: 'A1', task: 'T1', under: project, limit: 20, cursor: 'abc' });
  checkRequest(commands[7]!, { automation: 'A1', number: 1 });
  checkRequest(commands[8]!, { automation: 'A1', number: 1, expectedRunVersion: 2 });
  for (const request of commands.filter(request => request.method === 'POST')) writeHeaders(request);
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
    return Response.json(responses.signal, { status: 202 });
  });
  const delivered = await sendHook({ url, key: 'run-1', data: { status: 'failed' } }, { fetch });
  assert.equal(delivered.automationEnabled, true);
  if (delivered.automationEnabled) assert.equal(delivered.result.receipt.status, 'accepted');
  assert.equal(requests.length, 1);
  assert.match(requests[0]!.url.pathname, AUTOMATION_HOOK_PATH);
  assert.equal(AUTOMATION_HOOK_KEY_HEADER, 'Idempotency-Key');

  const disabled = await sendHook({ url, key: 'run-1', data: {} }, { fetch: async () => new Response(null, { status: 204 }) });
  assert.deepEqual(disabled, { automationEnabled: false, result: null });

  const replay = await sendHook({ url, key: 'run-1', data: {} }, { fetch: async () => Response.json({ ...responses.signal, duplicate: true }) });
  assert.equal(replay.automationEnabled, true);
  if (replay.automationEnabled) assert.equal(replay.result.duplicate, true);

  let called = false;
  await assert.rejects(sendHook({ url: 'http://127.0.0.1:4317/hooks/short', key: 'k', data: {} }, {
    fetch: async () => { called = true; return new Response(null, { status: 204 }); },
  }), TypeError);
  assert.equal(called, false);
});
