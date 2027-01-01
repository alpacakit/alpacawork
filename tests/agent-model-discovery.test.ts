import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
import { parse, stringify } from 'yaml';
import { BUNDLED_AGENT_MODELS, type AgentModelLists, type AgentSetting } from '@alpacawork/contract';
import { META_DIRECTORY } from '@alpacawork/raw';
import { releaseVercelPricing } from '@alpacawork/backend/test-dist/agents/vercel-pricing.js';
import { readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { inspectServerSettings } from '@alpacawork/backend/test-dist/server-settings.js';
import { initializeModelLists, modelListSourceKey, modelListsForAgents, refreshModelLists, releaseModelLists } from '@alpacawork/backend/test-dist/agents/model-lists.js';
import { initializeControlFixture } from './helpers/control-fixture.ts';

type Agents = Record<string, AgentSetting>;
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
  const path = file(join(META_DIRECTORY, 'agent-cli-model-lists.json'));
  const released: string[] = [];
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [{ id: 'openai/gpt-6.2-sol', pricing: { input: '0.000002' } }],
  }));
  t.after(async () => {
    for (const gate of released) writeFileSync(gate, '');
    await releaseModelLists(root);
    await releaseVercelPricing(root);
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
if (['auth', 'login'].includes(process.argv[2])) process.exit(existsSync(${JSON.stringify(file(`${name}.signed-out`))}) ? 1 : 0);
if (process.argv[2] === '--version') process.exit(0);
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
modelTest('a signed-out command leaves the last signed-in list usable', async t => {
  const ws = await workspace(t, { codex: {} });
  const cli = ws.executable('codex');
  cli.response(codexRows('alpha'));
  const before = (await ws.refresh()).codex!;
  cli.signOut();
  assert.deepEqual((await ws.refresh()).codex, { ...before, status: 'signed_out' });
  assert.equal(cli.calls(), 1);
});

modelTest('a first failed discovery uses bundled models without writing them to disk', async t => {
  const ws = await workspace(t);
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
  cli.response(agyRows('alpha'));
  ws.config({ agy: {}, alias: { adapter: 'agy', command: cli.run } });
  const lists = await ws.refresh();
  assert.deepEqual(ids(lists), ['alpha']);
  assert.deepEqual(lists.alias, lists.agy);
  assert.equal(cli.calls(), 1);
});

modelTest('switching executables during a refresh acquires the new target on the first request', async t => {
  const ws = await workspace(t);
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

modelTest('a PATH that grows keeps the lists read before, and a check reads the list of an agent installed or added since', async t => {
  const ws = await workspace(t, { codex: {}, agy: {} });
  initializeControlFixture(ws.root);
  const codex = ws.executable('codex'), agy = ws.executable('agy');
  codex.response(codexRows('alpha'));
  agy.response(agyRows('beta'));
  const late = ws.file('late');
  mkdirSync(late);
  renameSync(agy.run, join(late, 'agy'));
  const before = await ws.refresh();
  assert.deepEqual([before.codex!.models[0]!.id, before.codex!.status, before.agy!.status], ['alpha', 'ok', 'unavailable']);

  ws.environment.env.PATH = [ws.root, late].join(delimiter);
  assert.deepEqual(ws.listed(), before);
  const checked = await inspectServerSettings(ws.root, {}, ws.environment);
  assert.equal(checked.error, undefined);
  await until(() => ws.listed().agy!.status === 'ok');
  assert.deepEqual(ids(ws.listed()), ['beta']);
  assert.deepEqual(ws.listed().codex, before.codex);

  // An agent added to the settings after the server read its lists, as the first setup does.
  const added = ws.executable('added');
  added.response(agyRows('gamma'));
  ws.config({ codex: {}, agy: {}, added: { adapter: 'agy', command: added.run } });
  await inspectServerSettings(ws.root, {}, ws.environment);
  await until(() => ws.listed().added!.status === 'ok');
  assert.deepEqual(ids(ws.listed(), 'added'), ['gamma']);
  await inspectServerSettings(ws.root, {}, ws.environment);
  await releaseModelLists(ws.root);
  assert.deepEqual([codex.calls(), agy.calls(), added.calls()], [1, 1, 1], 'a list that was read is not read again at every check');
});

modelTest('a temporarily missing executable retains its list and last successful time', async t => {
  const ws = await workspace(t);
  const cli = ws.executable('agy');
  cli.response(agyRows('alpha'));
  const before = (await ws.refresh()).agy!;
  renameSync(cli.run, ws.file('retired'));
  const missing = (await ws.refresh()).agy!;
  assert.deepEqual(missing.models, before.models);
  assert.equal(missing.fetchedAt, before.fetchedAt);
  assert.equal(missing.status, 'unavailable');
});

modelTest('a late member of a batch cannot roll back an already refreshed target', async t => {
  const ws = await workspace(t);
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
  assert.deepEqual((await held).agy, { ...before, status: 'unavailable' });
  await later;
});

modelTest('different adapters, working directories and forwarded environments have independent results', async t => {
  const ws = await workspace(t);
  const cli = ws.executable('agy');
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
  const cli = ws.executable('agy');
  cli.response(agyRows('alpha'));
  await ws.refresh();
  const done = cli.response(agyRows('gamma'), { held: true });
  const older = ws.refresh();
  await until(() => cli.calls() === 2);
  renameSync(cli.run, ws.file('missing'));
  const failed = await ws.refresh();
  assert.deepEqual(ids(failed), ['alpha']);
  assert.equal(failed.agy?.status, 'unavailable');
  done();
  assert.deepEqual(await older, failed);
});

modelTest('a ready target is visible before another target in the same update finishes', async t => {
  const ws = await workspace(t);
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

modelTest('a malformed row in any source preserves the previous list', async t => {
  const ws = await workspace(t, { agy: {}, claude: {}, grok: {} });
  const agy = ws.executable('agy');
  const grok = ws.executable('grok');
  const claude = ws.executable('claude');
  const grokHeader = 'You are logged in with grok.com.\n\nDefault model: grok-4.7\n\nAvailable models:\n';
  claude.response('CLI diagnostic\n' + JSON.stringify({ type: 'control_response', response: {
    request_id: 'catalog', response: { models: [
      { value: 'default', resolvedModel: 'claude-opus-5-5' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', supportedEffortLevels: ['low', 'medium', 'high'] },
    ] },
  } }));
  agy.response(agyRows('alpha', 'beta'));
  grok.response(grokHeader + '  * grok-4.7 (default)\n  - grok-4.5\n');
  const before = await ws.refresh();
  assert.deepEqual(ids(before, 'grok'), ['grok-4.7', 'grok-4.5']);
  assert.deepEqual(before.grok?.models[1]?.options.effort?.values, ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(before.claude?.models, [{
    id: 'opus', aliases: ['claude-opus-5-5'], options: { effort: { values: ['low', 'medium', 'high'], recommended: 'medium' } },
  }]);
  agy.response(agyRows('alpha') + 'broken row\n');
  grok.response(grokHeader + '  * alpha (default)\n  - ???\n');
  claude.response('broken response');
  const failed = await ws.refresh();
  for (const profile of ['agy', 'claude', 'grok']) {
    assert.deepEqual(failed[profile]?.models, before[profile]?.models);
    assert.equal(failed[profile]?.fetchedAt, before[profile]?.fetchedAt);
    assert.equal(failed[profile]?.status, 'unavailable');
  }
});

modelTest('a successful command with no model rows keeps the previous list', async t => {
  const ws = await workspace(t);
  const cli = ws.executable('agy');
  cli.response(agyRows('alpha'));
  const before = (await ws.refresh()).agy!;
  cli.response('');
  assert.deepEqual((await ws.refresh()).agy, { ...before, status: 'unavailable' });
});

modelTest('a failed cache replacement preserves the live list and the next success repairs the cache', async t => {
  const ws = await workspace(t);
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
  const cli = ws.executable('agy');
  const agents = { agy: {} };
  for (const next of [{ agy: { params: {} } }, {}]) {
    ws.config(agents);
    cli.response(agyRows('alpha'));
    assert.deepEqual(ids(await ws.refresh()), ['alpha']);
    const calls = cli.calls();
    ws.config(next);
    assert.deepEqual(await ws.refresh(), {});
    assert.equal(cli.calls(), calls);
  }
  await releaseModelLists(ws.root);
  assert.deepEqual(JSON.parse(readFileSync(ws.path, 'utf8')), {});
});

modelTest('settings read the current list while executable resolution, acquisition and the cache rename are held', async t => {
  const ws = await workspace(t);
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
    assert.deepEqual(retained, { ...acquired, status: 'unavailable' });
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
