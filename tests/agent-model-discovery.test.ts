import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
import { parse, stringify } from 'yaml';
import { BUNDLED_AGENT_MODELS, resolveOfferedSelection, selectionOffer, type AgentModelLists, type AgentSetting } from '@alpacawork/contract';
import { META_DIRECTORY } from '@alpacawork/raw';
import { compileProfile, readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { initializeModelLists, modelListSourceKey, modelListsForAgents, refreshModelLists, releaseModelLists } from '@alpacawork/backend/test-dist/agents/model-lists.js';

type Agents = Record<string, AgentSetting>;
const google = { google: { models: { alpha: {}, beta: {}, gamma: {} } } };
const ids = (lists: AgentModelLists, profile = 'agy') => lists[profile]?.models.map(model => model.id);
const fixtureTime = '2026-12-21T00:00:00.000Z';
const modelTest = (name: string, fn: (t: TestContext) => Promise<void>) =>
  test(name, { skip: process.platform === 'win32', timeout: 12000 }, fn);

function deferred<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function until(condition: () => unknown) {
  const deadline = performance.now() + 4000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, 'timed out waiting for the fixture');
    await delay(5);
  }
}

async function workspace(t: TestContext, agents: Agents = { agy: {} }, changed?: () => void, sharedEnv?: NodeJS.ProcessEnv) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-discovery-')));
  mkdirSync(join(root, META_DIRECTORY));
  const file = (name: string) => join(root, name);
  const path = file(join(META_DIRECTORY, 'agent-model-lists.json'));
  const released: string[] = [];
  t.after(async () => {
    for (const gate of released) writeFileSync(gate, '');
    await releaseModelLists(root);
    rmSync(root, { recursive: true, force: true });
  });
  const config = (next: Agents) => writeFileSync(file('config.yaml'), stringify({ agents: next }));
  config(agents);
  const current = () => {
    const settings = readAgentsSettings(root);
    if (!settings.ok) throw settings.error;
    return settings.config.agents;
  };
  const environment = { cwd: root, env: sharedEnv ?? { HOME: root, PATH: root, FIXTURE_FLAVOR: 'other' } };
  await initializeModelLists(root, environment, changed);
  const refresh = () => refreshModelLists(root, current(), environment, current);
  const listed = () => modelListsForAgents(root, current());

  function executable(name: string) {
    const run = file(name);
    const queue = file(`${name}.queue`), log = file(`${name}.calls`);
    // A replacement link can point at this same script while each executable keeps its own queue.
    writeFileSync(run, `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
if (process.argv[2] === 'login') process.exit(existsSync(${JSON.stringify(file(`${name}.signed-out`))}) ? 1 : 0);
const queue = ${JSON.stringify(queue)}, log = ${JSON.stringify(log)};
const steps = readFileSync(queue, 'utf8').trimEnd().split('\\n').map(line => JSON.parse(line));
const i = existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\\n').length : 0;
const step = steps[i];
appendFileSync(log, process.cwd() + '\\n');
if (!step) process.exit(70);
const finish = () => {
  const output = process.argv[2] === 'debug' ? step.codex ?? step.stdout
    : process.env.FIXTURE_FLAVOR ? step.byEnvironment ?? step.stdout : step.stdout;
  process.stdout.write(output);
  process.exitCode = step.status ?? 0;
};
if (!step.gate) finish();
else {
  const poll = setInterval(() => { if (existsSync(step.gate)) { clearInterval(poll); finish(); } }, 5);
}
`, { mode: 0o700 });
    const response = (stdout: string, options: { status?: number; held?: boolean; byEnvironment?: string; codex?: string } = {}) => {
      const gate = options.held ? file(`${name}.gate-${released.length}`) : undefined;
      if (gate) released.push(gate);
      appendFileSync(queue, JSON.stringify({ stdout, gate, status: options.status, byEnvironment: options.byEnvironment, codex: options.codex }) + '\n');
      return () => { if (gate) writeFileSync(gate, ''); };
    };
    const directories = () => existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : [];
    return { run, response, directories, calls: () => directories().length,
      signOut: () => writeFileSync(file(`${name}.signed-out`), '') };
  }
  return { root, environment, file, path, config, refresh, listed, executable };
}

const agyRows = (...models: string[]) => models.map(id => `${id}\t${id}\n`).join('');
const codexRows = (...models: string[]) => JSON.stringify({ models: models.map(slug => ({
  slug, visibility: 'list', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'medium' }],
})) });
const mockGoogle = (t: TestContext) => t.mock.method(globalThis, 'fetch', async () => Response.json(google));

modelTest('a 304 reuses the matching provider response after a successful download', async t => {
  const ws = await workspace(t);
  const cli = ws.executable('agy');
  const headers: (string | null)[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, { headers: requestHeaders }: RequestInit = {}) => {
    headers.push(new Headers(requestHeaders).get('If-None-Match'));
    return headers.length === 2
      ? Response.json(google, { headers: { ETag: '"fixture"' } })
      : new Response(null, { status: 304 });
  });

  cli.response(agyRows('alpha'));
  assert.equal((await ws.refresh()).agy?.fetchedAt, null);
  cli.response(agyRows('alpha'));
  const first = (await ws.refresh()).agy!;
  assert.ok(first.fetchedAt);
  cli.response(agyRows('beta'));
  const reused = (await ws.refresh()).agy!;
  assert.equal(reused.sources['models.dev'], 'ok');
  assert.deepEqual(reused.models.map(({ id }) => id), ['beta']);
  assert.deepEqual(headers, [null, null, '"fixture"']);
});

modelTest('a failed supplemental source preserves the complete last list and its launch default', async t => {
  const agents = { agy: { initialModel: 'beta', models: { alpha: { use: false }, beta: {}, gamma: {} } } };
  const ws = await workspace(t, agents);
  const cli = ws.executable('agy');
  let available = true;
  t.mock.method(globalThis, 'fetch', async () => available ? Response.json(google) : new Response(null, { status: 503 }));
  cli.response(agyRows('alpha', 'beta', 'gamma'));
  const before = (await ws.refresh()).agy!;
  available = false;
  cli.response(agyRows('alpha'));
  assert.deepEqual((await ws.refresh()).agy, { ...before, sources: { cli: 'ok', 'models.dev': 'unavailable' } });
  const settings = readAgentsSettings(ws.root);
  assert.ok(settings.ok);
  assert.equal(resolveOfferedSelection(selectionOffer(compileProfile(settings.config, 'agy'))).values.model, 'beta');
});

modelTest('a signed-out command leaves the last signed-in list usable', async t => {
  const ws = await workspace(t, { codex: {} });
  const cli = ws.executable('codex');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ openai: { models: { alpha: {} } } }));
  cli.response(codexRows('alpha'));
  const before = (await ws.refresh()).codex!;
  cli.signOut();
  assert.deepEqual((await ws.refresh()).codex, { ...before, sources: { cli: 'signed_out', 'models.dev': 'ok' } });
  assert.equal(cli.calls(), 1);
});

modelTest('a first failed discovery uses bundled models without writing them to disk', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  ws.executable('agy').response('', { status: 1 });
  const list = (await ws.refresh()).agy!;
  assert.deepEqual(list.models, BUNDLED_AGENT_MODELS.agy?.models);
  assert.equal(list.fetchedAt, null);
  await releaseModelLists(ws.root);
  assert.equal(existsSync(ws.path), false);
});

modelTest('PATH and absolute spellings acquire the same executable once', async t => {
  const ws = await workspace(t);
  const cli = ws.executable('agy');
  const fetch = mockGoogle(t);
  cli.response(agyRows('alpha'));
  ws.config({ agy: {}, alias: { adapter: 'agy', command: cli.run } });
  const lists = await ws.refresh();
  assert.deepEqual(ids(lists), ['alpha']);
  assert.deepEqual(lists.alias, lists.agy);
  assert.equal(cli.calls(), 1);
  assert.equal(fetch.mock.callCount(), 1);
});

modelTest('switching executables during a refresh acquires the new target on the first request', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  const a = ws.executable('agy-a'), b = ws.executable('agy-b');
  const doneA = a.response(agyRows('alpha'), { held: true });
  ws.config({ agy: { command: a.run } });
  const first = ws.refresh();
  await until(() => a.calls() === 1);
  b.response(agyRows('beta'));
  ws.config({ agy: { command: b.run } });
  assert.deepEqual(ids(await ws.refresh()), ['beta']);
  doneA();
  assert.deepEqual(ids(await first), ['beta']);
  await releaseModelLists(ws.root);
  assert.deepEqual(Object.values(JSON.parse(readFileSync(ws.path, 'utf8')) as AgentModelLists)
    .map(list => list.models[0]?.id), ['beta']);
});

modelTest('a temporarily missing executable retains its list and last successful time', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  const cli = ws.executable('agy');
  cli.response(agyRows('alpha'));
  const before = (await ws.refresh()).agy!;
  renameSync(cli.run, ws.file('retired'));
  const missing = (await ws.refresh()).agy!;
  assert.deepEqual(missing.models, before.models);
  assert.equal(missing.fetchedAt, before.fetchedAt);
  assert.equal(missing.sources.cli, 'unavailable');
});

modelTest('a late member of a batch cannot roll back an already refreshed target', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  const a = ws.executable('agy'), b = ws.executable('other');
  a.response(agyRows('alpha'));
  const doneB = b.response(agyRows('gamma'), { held: true });
  ws.config({ agy: {}, other: { adapter: 'agy', command: b.run } });
  const batch = ws.refresh();
  await until(() => ids(ws.listed())?.[0] === 'alpha' && b.calls() === 1);
  ws.config({ agy: {} });
  a.response(agyRows('beta'));
  assert.deepEqual(ids(await ws.refresh()), ['beta']);
  doneB();
  assert.deepEqual(ids(await batch), ['beta']);
  await releaseModelLists(ws.root);
  assert.deepEqual(Object.values(JSON.parse(readFileSync(ws.path, 'utf8')) as AgentModelLists)
    .map(list => list.models[0]?.id), ['beta']);
});

modelTest('overlapping requests for one executable join the running discovery', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  const cli = ws.executable('agy');
  const done = cli.response(agyRows('alpha'), { held: true });
  const first = ws.refresh();
  await until(() => cli.calls() === 1);
  // The alias arrives in a later request, while the first command is still running.
  ws.config({ agy: {}, alias: { adapter: 'agy', command: cli.run } });
  const joined = ws.refresh();
  await Promise.resolve();
  done();
  for (const lists of await Promise.all([first, joined])) assert.deepEqual(lists.alias, lists.agy);
  assert.equal(cli.calls(), 1);
});

function controlledDeadlines(t: TestContext) {
  const timers: AbortController[] = [];
  t.mock.method(AbortSignal, 'timeout', () => {
    const timer = new AbortController();
    timers.push(timer);
    return timer.signal;
  });
  return timers;
}

modelTest('a slow resolver that joins a later refresh returns by its own deadline', async t => {
  let notices = 0;
  const ws = await workspace(t, { agy: {} }, () => { notices++; });
  mockGoogle(t);
  const cli = ws.executable('agy');
  cli.response(agyRows('alpha'));
  const before = await ws.refresh();
  const finishCli = cli.response(agyRows('beta'), { held: true });
  const deadlines = controlledDeadlines(t);
  const resolving = deferred<void>(), finishResolve = deferred<void>();
  let resolveCalls = 0, firstReturned = false, laterReturned = false;
  const stub = t.mock.method(fs, 'realpath', async path => {
    if (path === cli.run && ++resolveCalls === 1) {
      resolving.resolve();
      await finishResolve.promise;
    }
    return realpathSync(path);
  });
  syncBuiltinESMExports();
  try {
    const first = ws.refresh().then(lists => { firstReturned = true; return lists; });
    await resolving.promise;
    const later = ws.refresh().then(lists => { laterReturned = true; return lists; });
    await until(() => cli.calls() === 2);
    finishResolve.resolve();
    await tick();
    assert.equal(firstReturned, false);
    deadlines[0]!.abort();
    await tick();
    assert.equal(firstReturned, true);
    assert.deepEqual(await first, before);
    assert.equal(laterReturned, false);
    assert.equal(notices, 1);
    finishCli();
    assert.deepEqual(ids(await later), ['beta']);
    assert.deepEqual(ids(ws.listed()), ['beta']);
    assert.equal(notices, 2);
    assert.equal(cli.calls(), 2);
  } finally {
    finishResolve.resolve();
    finishCli();
    await releaseModelLists(ws.root);
    stub.mock.restore();
    syncBuiltinESMExports();
  }
});

modelTest('a timed-out command leaves its previous list and cannot block other refreshes or reads', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  const a = ws.executable('agy'), b = ws.executable('other');
  a.response(agyRows('alpha'));
  const before = (await ws.refresh()).agy!;
  const timers = controlledDeadlines(t);
  a.response(agyRows('gamma'), { held: true });
  const held = ws.refresh();
  await until(() => a.calls() === 2);
  assert.deepEqual(ws.listed().agy, before);
  ws.config({ agy: {}, other: { adapter: 'agy', command: b.run } });
  b.response(agyRows('beta'));
  const later = ws.refresh();
  await until(() => ids(ws.listed(), 'other')?.[0] === 'beta');
  assert.deepEqual(ws.listed().agy, before);
  timers[1]!.abort();
  assert.deepEqual((await held).agy, { ...before, sources: { ...before.sources, cli: 'unavailable' } });
  await later;
});

modelTest('the initial model stays available after the executable returns during a provider outage', async t => {
  const ws = await workspace(t, { agy: { initialModel: 'beta', models: { alpha: { use: false }, beta: {} } } });
  const cli = ws.executable('agy');
  let available = true;
  t.mock.method(globalThis, 'fetch', async () => available ? Response.json(google) : new Response(null, { status: 503 }));
  cli.response(agyRows('alpha', 'beta'));
  const before = (await ws.refresh()).agy!;
  const hidden = ws.file('hidden');
  renameSync(cli.run, hidden);
  await ws.refresh();

  renameSync(hidden, cli.run);
  available = false;
  cli.response(agyRows('alpha'));
  const after = (await ws.refresh()).agy!;
  assert.deepEqual(after, { ...before, sources: { cli: 'ok', 'models.dev': 'unavailable' } });
  const settings = readAgentsSettings(ws.root);
  assert.ok(settings.ok);
  assert.equal(resolveOfferedSelection(selectionOffer(compileProfile(settings.config, 'agy'))).values.model, 'beta');
});

modelTest('different adapters, working directories and forwarded environments have independent results', async t => {
  const ws = await workspace(t);
  const cli = ws.executable('agy');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...google, openai: { models: { beta: {} } } }));
  const responses = { byEnvironment: agyRows('gamma'), codex: codexRows('beta') };
  for (let i = 0; i < 3; i++) cli.response(agyRows('alpha'), responses);
  ws.config({ agy: {}, environment: { adapter: 'agy', env: ['FIXTURE_FLAVOR'] }, codex: { command: cli.run } });
  const lists = await ws.refresh();
  assert.deepEqual(ids(lists), ['alpha']);
  assert.deepEqual(ids(lists, 'environment'), ['gamma']);
  assert.deepEqual(ids(lists, 'codex'), ['beta']);
  assert.deepEqual(cli.directories(), [ws.root, ws.root, ws.root]);
  const elsewhere = await workspace(t, { agy: {} }, undefined, ws.environment.env);
  assert.notEqual(modelListSourceKey('agy', {}, ws.environment), modelListSourceKey('agy', {}, elsewhere.environment));
  cli.response(agyRows('gamma'));
  assert.deepEqual(ids(await elsewhere.refresh()), ['gamma']);
  assert.equal(cli.directories().at(-1), elsewhere.root);
});

modelTest('deleting one alias in flight still delivers the list to the remaining alias', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  const cli = ws.executable('agy');
  ws.config({ agy: {}, alias: { adapter: 'agy', command: cli.run } });
  const done = cli.response(agyRows('alpha'), { held: true });
  const refresh = ws.refresh();
  await until(() => cli.calls() === 1);
  ws.config({ alias: { adapter: 'agy', command: cli.run } });
  done();
  const lists = await refresh;
  assert.deepEqual(Object.keys(lists), ['alias']);
  assert.deepEqual(ids(lists, 'alias'), ['alpha']);
  await releaseModelLists(ws.root);
  assert.equal(Object.keys(JSON.parse(readFileSync(ws.path, 'utf8'))).length, 1);
});

modelTest('an older success or failure cannot overwrite a newer success for the same setting', async t => {
  mockGoogle(t);
  for (const status of [0, 1]) {
    const ws = await workspace(t);
    const a = ws.executable('a'), b = ws.executable('b');
    const link = ws.file('agy');
    symlinkSync(a.run, link);
    const done = a.response(agyRows('alpha'), { held: true, status });
    const older = ws.refresh();
    await until(() => a.calls() === 1);
    rmSync(link);
    symlinkSync(b.run, link);
    b.response(agyRows('beta'));
    const newer = await ws.refresh();
    assert.deepEqual(ids(newer), ['beta']);
    done();
    assert.deepEqual(await older, newer);
  }
});

modelTest('a newer failure keeps its status and prevents an older success from replacing the list', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  const cli = ws.executable('agy');
  cli.response(agyRows('alpha'));
  await ws.refresh();
  const done = cli.response(agyRows('gamma'), { held: true });
  const older = ws.refresh();
  await until(() => cli.calls() === 2);
  renameSync(cli.run, ws.file('missing'));
  const failed = await ws.refresh();
  assert.deepEqual(ids(failed), ['alpha']);
  assert.equal(failed.agy?.sources.cli, 'unavailable');
  done();
  assert.deepEqual(await older, failed);
});

modelTest('a ready target is visible before another target in the same update finishes', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  const a = ws.executable('agy'), b = ws.executable('other');
  a.response(agyRows('alpha'));
  await ws.refresh();
  const doneA = a.response(agyRows('gamma'), { held: true });
  b.response(agyRows('beta'));
  ws.config({ agy: {}, other: { adapter: 'agy', command: b.run } });
  const batch = ws.refresh();
  await until(() => ids(ws.listed(), 'other')?.[0] === 'beta');
  assert.deepEqual(ids(ws.listed()), ['alpha']);
  doneA();
  assert.deepEqual(ids(await batch), ['gamma']);
});

modelTest('a provider download has a deadline independent of the first trial that shares it', async t => {
  const ws = await workspace(t);
  const a = ws.executable('agy'), b = ws.executable('other');
  const timers = controlledDeadlines(t);
  const response = deferred<Response>();
  const transport = t.mock.method(globalThis, 'fetch', (_url: RequestInfo | URL, { signal }: RequestInit = {}) => {
    assert.ok(signal);
    signal.addEventListener('abort', () => response.reject(signal.reason), { once: true });
    return response.promise;
  });
  t.after(() => response.resolve(new Response(null, { status: 503 })));
  a.response(agyRows('alpha'));
  const first = ws.refresh();
  await until(() => transport.mock.callCount() === 1);
  b.response(agyRows('beta'));
  ws.config({ agy: {}, other: { adapter: 'agy', command: b.run } });
  const later = ws.refresh();
  await until(() => b.calls() === 1);
  timers[1]!.abort();
  assert.equal((await first).agy?.fetchedAt, null);
  response.resolve(Response.json(google));
  assert.deepEqual(ids(await later, 'other'), ['beta']);
  assert.equal(transport.mock.callCount(), 1);
});

modelTest('a malformed row in any source preserves the previous list', async t => {
  const ws = await workspace(t, { agy: {}, claude: {}, grok: {} });
  const agy = ws.executable('agy');
  const grok = ws.executable('grok');
  ws.executable('claude');
  let anthropic: unknown = { models: { opus: { family: 'claude-opus' }, sonnet: { family: 'claude-sonnet' } } };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...google, anthropic, xai: { models: { alpha: {} } } }));
  const grokHeader = 'Default model: alpha\n\nAvailable models:\n';
  agy.response(agyRows('alpha', 'beta'));
  grok.response(grokHeader + '  * alpha (default)\n  - beta\n');
  const before = await ws.refresh();
  assert.deepEqual(ids(before, 'grok'), ['alpha', 'beta']);
  assert.deepEqual(ids(before, 'claude'), ['opus', 'sonnet']);
  agy.response(agyRows('alpha') + 'broken row\n');
  grok.response(grokHeader + '  * alpha (default)\n  - ???\n');
  anthropic = { models: { opus: { family: 42 }, sonnet: { family: 'claude-sonnet' } } };
  const failed = await ws.refresh();
  for (const profile of ['agy', 'claude', 'grok']) {
    assert.deepEqual(failed[profile]?.models, before[profile]?.models);
    assert.equal(failed[profile]?.fetchedAt, before[profile]?.fetchedAt);
    assert.equal(failed[profile]?.sources[profile === 'claude' ? 'models.dev' : 'cli'], 'unavailable');
  }
});

modelTest('a successful command with no model rows keeps the previous list', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  const cli = ws.executable('agy');
  cli.response(agyRows('alpha'));
  const before = (await ws.refresh()).agy!;
  cli.response('');
  assert.deepEqual((await ws.refresh()).agy, { ...before, sources: { cli: 'unavailable', 'models.dev': 'ok' } });
});

modelTest('a failed cache replacement preserves the live list and the next success repairs the cache', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  const cli = ws.executable('agy');
  const rename = fs.rename;
  let fail = true;
  const stub = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === ws.path && fail) {
      fail = false;
      throw new Error('Synthetic cache replacement failure');
    }
    await rename(from, to);
  });
  const log = t.mock.method(console, 'error', () => {});
  syncBuiltinESMExports();
  try {
    cli.response(agyRows('alpha'));
    assert.deepEqual(ids(await ws.refresh()), ['alpha']);
    await until(() => log.mock.callCount() > 0);
    assert.equal(existsSync(ws.path), false);
    assert.deepEqual(ids(ws.listed()), ['alpha']);
    cli.response(agyRows('alpha'));
    assert.deepEqual(ids(await ws.refresh()), ['alpha']);
  } finally {
    await releaseModelLists(ws.root);
    stub.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(Object.values(JSON.parse(readFileSync(ws.path, 'utf8')) as AgentModelLists)
    .map(list => list.models[0]?.id), ['alpha']);
});

modelTest('an unchanged successful list records the new fetch time without another notice', async t => {
  let notices = 0;
  const ws = await workspace(t, { agy: {} }, () => { notices++; });
  mockGoogle(t);
  const cli = ws.executable('agy');
  t.mock.timers.enable({ apis: ['Date'], now: new Date(fixtureTime) });
  cli.response(agyRows('alpha'));
  assert.equal((await ws.refresh()).agy?.fetchedAt, fixtureTime);
  t.mock.timers.tick(1000);
  cli.response(agyRows('alpha'));
  const refreshed = await ws.refresh();
  assert.equal(notices, 1);
  assert.equal(refreshed.agy?.fetchedAt, '2026-12-21T00:00:01.000Z');
  await releaseModelLists(ws.root);
  assert.equal(Object.values(JSON.parse(readFileSync(ws.path, 'utf8')) as AgentModelLists)[0]?.fetchedAt, refreshed.agy?.fetchedAt);
});

modelTest('removing listed agents or making them manual skips discovery and drops unreferenced caches', async t => {
  const ws = await workspace(t);
  const fetch = mockGoogle(t);
  const cli = ws.executable('agy');
  const agents = { agy: {} };
  for (const next of [{ agy: { params: {} } }, {}]) {
    ws.config(agents);
    cli.response(agyRows('alpha'));
    assert.deepEqual(ids(await ws.refresh()), ['alpha']);
    const requests = fetch.mock.callCount(), calls = cli.calls();
    ws.config(next);
    assert.deepEqual(await ws.refresh(), {});
    assert.equal(fetch.mock.callCount(), requests);
    assert.equal(cli.calls(), calls);
  }
  await releaseModelLists(ws.root);
  assert.deepEqual(JSON.parse(readFileSync(ws.path, 'utf8')), {});
});

modelTest('settings read the current list while executable resolution, acquisition and the cache rename are held', async t => {
  const ws = await workspace(t);
  mockGoogle(t);
  const a = ws.executable('agy'), b = ws.executable('other');
  const rename = fs.rename, realpath = fs.realpath;
  const timers = controlledDeadlines(t);
  let resolving = deferred<void>(), finishResolve = deferred<void>();
  const resolution = t.mock.method(fs, 'realpath', async path => {
    if (path === b.run) {
      resolving.resolve();
      await finishResolve.promise;
    }
    return realpath(path);
  });
  const started = deferred<void>();
  const finishWrite = deferred<void>();
  const stub = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === ws.path) {
      started.resolve();
      await finishWrite.promise;
    }
    await rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    a.response(agyRows('alpha'));
    await ws.refresh();
    await started.promise;
    const done = b.response(agyRows('beta'), { held: true });
    ws.config({ agy: {}, other: { adapter: 'agy', command: b.run } });
    const pending = ws.refresh();
    await resolving.promise;
    const reading = readAgentsSettings(ws.root);
    assert.ok(reading.ok);
    assert.deepEqual(ids(reading.config.modelLists ?? {}), ['alpha']);
    assert.equal(reading.config.modelLists?.other?.fetchedAt, null);
    assert.equal(b.calls(), 0);
    finishResolve.resolve();
    await until(() => b.calls() === 1);
    renameSync(a.run, ws.file('hidden'));
    const settings = readAgentsSettings(ws.root);
    assert.ok(settings.ok);
    assert.deepEqual(ids(settings.config.modelLists ?? {}), ['alpha']);
    assert.equal(settings.config.modelLists?.other?.fetchedAt, null);
    assert.equal(existsSync(ws.path), false);
    done();
    const acquired = (await pending).other!;
    assert.deepEqual(acquired.models.map(model => model.id), ['beta']);
    finishWrite.resolve();
    await until(() => existsSync(ws.path) && Object.keys(JSON.parse(readFileSync(ws.path, 'utf8'))).length === 2);
    const saved = Object.values(JSON.parse(readFileSync(ws.path, 'utf8')) as AgentModelLists).map(list => list.models[0]?.id);
    assert.deepEqual(saved.sort(), ['alpha', 'beta']);
    assert.deepEqual(Object.keys(parse(readFileSync(ws.file('config.yaml'), 'utf8')).agents), ['agy', 'other']);

    resolving = deferred<void>();
    finishResolve = deferred<void>();
    ws.config({ other: { adapter: 'agy', command: b.run } });
    const timer = timers.length;
    const expired = ws.refresh();
    await resolving.promise;
    timers[timer + 1]!.abort();
    const retained = (await expired).other!;
    assert.deepEqual(retained, { ...acquired, sources: { cli: 'unavailable', 'models.dev': 'unavailable' } });
    assert.equal(b.calls(), 1);
  } finally {
    finishResolve.resolve();
    finishWrite.resolve();
    await releaseModelLists(ws.root);
    stub.mock.restore();
    resolution.mock.restore();
    syncBuiltinESMExports();
  }
});
