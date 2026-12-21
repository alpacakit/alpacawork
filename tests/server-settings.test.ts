import { writeFixtureModelRoots } from './helpers/model-rules-fixture.ts';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { commandFetch as fetch } from './helpers/command-fetch.ts';
import { httpStatus } from './helpers/http-cli.ts';
import { initializeControlFixture, currentTaskLog } from './helpers/control-fixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parse, stringify } from 'yaml';
import { compileAgentSetting, DEFAULT_LIMITS, DEFAULT_SCHEMA, resolveOfferedSelection, selectionOffer, type Limits } from '@alpacawork/contract';
import { checkAgentsText, configSetInput } from '@alpacawork/contract/config-yaml';
import { Problem, errorBody, parseInput } from '@alpacawork/core';
import { FileWriter } from '@alpacawork/backend/test-dist/raw/storage.js';
import { readServerSettings, saveServerSettings } from '@alpacawork/backend/test-dist/server-settings.js';
import { startServer } from '@alpacawork/backend/test-dist/receiver/server.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { ControlTaskStore, readControl } from '@alpacawork/backend/test-dist/control/task-store.js';
import { readSchema } from '@alpacawork/backend/test-dist/control/field-commands.js';
import { CoordinatorConversation } from '@alpacawork/backend/test-dist/coordinator/conversation.js';
import { RunStore } from '@alpacawork/runs';

const AGENTS = stringify({ agents: { claude: {
  ...fixtureAgentSetting('claude'), params: { model: ['opus', 'sonnet'], effort: [] },
} } }).replace('  claude:', '  # about claude\n  claude:')
  .replace('      model:\n        - opus\n        - sonnet', '      model: [opus, sonnet] # inline');
const CONFIG = `# hand-written comment stays
limits:
  parallel: 2
${AGENTS}`;
function setup(t: { after: (fn: () => void) => void }, config = CONFIG) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'server-settings-')));
  const writer = new FileWriter(root);
  let project: string;
  try { writer.save('config.yaml', null, Buffer.from(config)); project = initializeControlFixture(root); } finally { writer.close(); }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, project };
}
const limits: Limits = { ...DEFAULT_LIMITS, parallel: 2 };
const rest = (changes: Partial<Limits> = {}) => stringify({ limits: { ...limits, ...changes } });
const file = (root: string) => readFileSync(join(root, 'config.yaml'), 'utf8');
const save = (root: string, input: { config: string; agents: string; expectedConfigHash: string | null }) =>
  saveServerSettings(root, parseInput(configSetInput, input));

test('the agents rules pass a working block and name the line of each problem', () => {
  assert.deepEqual(checkAgentsText(AGENTS).issues, []);
  const issue = (text: string) => checkAgentsText(text).issues.map(({ line, kind, path }) => ({ line, kind, path }));
  assert.deepEqual(issue('agents:\n  claude: [unclosed\n')[0]?.kind, 'yaml');
  assert.deepEqual(issue('limits: {}\nagents: {}\n'), [{ line: 1, kind: 'top', path: '' }]);
  const duplicate = issue(AGENTS.replace('[opus, sonnet]', '[opus, opus]'));
  assert.ok(duplicate.some(item => item.line > 0 && item.path.startsWith('agents.claude.params.model')));

});

test('agent settings can change from the screen, and only the agents lines are replaced', async t => {
  const { root } = setup(t);
  const before = await readServerSettings(root);
  assert.equal(before.agentsText, AGENTS);
  const edited = AGENTS.replace('[opus, sonnet]', '[sonnet, opus]').replace('# about claude', '# edited by hand on screen')
    + stringify({ codex: fixtureAgentSetting('codex') }).split('\n').map(line => line ? '  ' + line : line).join('\n');
  const saved = await save(root, { config: rest(), agents: edited, expectedConfigHash: before.hash });
  assert.equal(file(root), CONFIG.replace(AGENTS, edited), 'every other line stays byte for byte');
  assert.equal(saved.hash, (await readServerSettings(root)).hash);
  assert.equal(saved.agentsText, edited);
});

test('a limits change keeps comments, leaves unchanged defaults unwritten, and keeps the agents block as typed', async t => {
  const { root } = setup(t);
  const before = await readServerSettings(root);
  const typed = AGENTS.replace('[opus, sonnet]', '[opus,   sonnet]');
  const saved = await save(root, { config: rest({ parallel: 3 }), agents: typed, expectedConfigHash: before.hash });
  assert(file(root).includes(typed));
  assert.equal(saved.agentsText, typed);
  assert.match(file(root), /# hand-written comment stays/);
  assert.match(file(root), /# about claude/);
  assert.match(file(root), /parallel: 3/);
  assert.doesNotMatch(file(root), /children_per_run/);
  assert.equal(saved.limits.parallel, 3);
});

test('the settings screen saves limits.attachment_mib from 1 to 500 MiB', async t => {
  const { root } = setup(t);
  const before = await readServerSettings(root);
  assert.equal(before.limits.attachment_mib, 50);
  const saved = await save(root, { config: rest({ attachment_mib: 80 }), agents: before.agentsText, expectedConfigHash: before.hash });
  assert.match(file(root), /attachment_mib: 80/);
  assert.equal((await readServerSettings(root)).limits.attachment_mib, 80);
  for (const value of [0, 501, 2.5])
    await assert.rejects(async () => save(root, { config: rest({ attachment_mib: value }), agents: saved.agentsText, expectedConfigHash: saved.hash! }),
      (error: any) => error.code === 'invalid_input' && error.issues?.some((issue: { path: string }) => issue.path === 'limits.attachment_mib'));
});

test('both AI stacks round-trip every selected value while the next launch displays applied values', async t => {
  const agents = stringify({ agents: {
    claude: { ...fixtureAgentSetting('claude'), command: process.execPath, without: { opus: ['effort'] } }, copilot: {}, pi: {},
  } });
  const { root } = setup(t, agents);
  const written = [{ agent: 'claude', values: { model: 'opus', effort: 'low' } },
    { agent: 'copilot', values: {} }, { agent: 'pi', values: {} }];
  const before = await readServerSettings(root);
  writeFixtureModelRoots(root, { tasks: written, coordinator: [...written, 'stop'] });
  const read = await readServerSettings(root);
  assert.equal(read.hash, before.hash);
  assert.deepEqual(read.aiStack, written);
  assert.deepEqual(read.coordinatorAiStack, [...written, 'stop']);
  assert.deepEqual([read.modelRoots.tasks.latestVersion, read.modelRoots.coordinator.latestVersion], [1, 1]);
  assert.equal(parse(file(root)).aiStack, undefined);
  assert.equal(parse(file(root)).coordinatorAiStack, undefined);

  const owner = new CoordinatorConversation(root), conversation = owner.read();
  assert.deepEqual(conversation.nextLaunch, { agent: 'claude', values: { model: 'opus' } });
  owner.ask({ conversationId: conversation.id, id: crypto.randomUUID(), text: 'Synthetic message', attachments: [] });
  const store = new RunStore(root, { busyTimeoutMs: 1000 });
  try {
    const launch = store.coordinatorHead(conversation.id)!.launch;
    assert.deepEqual(launch.values, written[0]!.values);
    assert.ok(!launch.argv.includes('--effort'));
  } finally { store.close(); }
});

test('saving agent settings preserves the explicit order even when a candidate becomes unavailable', async t => {
  const low = { agent: 'claude', values: { model: 'opus', effort: 'low' } };
  const agents = { claude: { ...fixtureAgentSetting('claude'), without: { opus: ['effort'] } }, pi: {} };
  const { root } = setup(t, stringify({ agents }));
  writeFixtureModelRoots(root, { tasks: [low] });
  const before = await readServerSettings(root);
  const edited = stringify({ agents: { ...agents, claude: { ...agents.claude, params: { ...agents.claude.params, effort: ['medium', 'high'] } } } });
  const saved = await save(root, { config: rest(), agents: edited, expectedConfigHash: before.hash });
  assert.deepEqual(saved.aiStack, [low]);
  assert.deepEqual(saved.modelRoots, before.modelRoots);
  assert.equal(saved.agentsText, edited);
});

test('a project\'s name, values and fields are its Task\'s; config.yaml and its hash stay', async t => {
  const { root, project } = setup(t);
  const before = await readServerSettings(root);
  const commands = new ControlTaskCommands(root, { kind: 'human' });
  const hash = async (id: string) => (await new ControlTaskStore(root).get(id)).hash;
  const nested = (await commands.create({ kind: 'project', color: '#39659b', parentId: project, userRequested: null, tasks: [{ title: 'Nested' }] })).tasks[0];
  const task = (await commands.create({ parentId: nested.id, userRequested: null, tasks: [{ title: 'Work' }] })).tasks[0];
  assert.equal(readSchema(root, task.id).from, null, 'no project has fields of its own: the default schema');
  const saved = (await commands.update({ id: project, title: 'Launch Room', values: { project_policy: 'Ship it' },
    reason: 'Set project policy for test', expectedTaskHash: await hash(project) })).task;
  // One save carries the title record and the values record.
  assert.deepEqual([saved.title, saved.values, saved.version], ['Launch Room', { project_policy: 'Ship it' }, 2]);
  assert.deepEqual(currentTaskLog(root,project).slice(1).map(entry => entry.kind), ['retitled', 'body_updated']);
  // A project's own fields hold for every Task below a project that has none of its own; inheriting drops them.
  await commands.setSchema({ task: project, fields: [...DEFAULT_SCHEMA].reverse(), expectedTaskHash: await hash(project) });
  assert.equal(readSchema(root, task.id).from, project);
  await commands.setSchema({ task: project, fields: null, expectedTaskHash: await hash(project) });
  assert.equal(readSchema(root, task.id).from, null);
  assert.equal(file(root), CONFIG);
  // The screen's hash is config.yaml's bytes alone, so a project's change refuses no settings save.
  assert.equal((await readServerSettings(root)).hash, before.hash);
  assert.equal((await save(root, { config: rest({ parallel: 3 }), agents: before.agentsText, expectedConfigHash: before.hash }))
    .limits.parallel, 3);
});

test('a project name or extracts left in config.yaml are reported: they belong to the project Task now', async t => {
  for (const legacy of ['project_name: Old\n', 'extracts: []\n']) {
    const { root } = setup(t, `${legacy}${CONFIG}`);
    const settings = await readServerSettings(root);
    assert.match(settings.error?.message ?? '', /Unrecognized key/);
  }
});

test('nothing changed writes nothing; a broken block or a stale hash writes nothing', async t => {
  const { root } = setup(t);
  const first = await readServerSettings(root);
  const agentsText = first.agentsText;
  const { hash } = await save(root, { config: rest(), agents: agentsText, expectedConfigHash: first.hash });
  assert.equal(hash, first.hash);
  assert.equal((await save(root, { config: rest(), agents: agentsText, expectedConfigHash: hash })).hash, hash);
  assert.equal(file(root), CONFIG);
  await assert.rejects(async () => save(root, { config: rest(), agents: AGENTS.replace('[opus, sonnet]', '[opus, opus]'), expectedConfigHash: hash }),
    (error: any) => error.code === 'invalid_input' && error.issues?.some((issue: { path: string; params?: { line?: number } }) =>
      issue.path === 'agentsText' && (issue.params?.line ?? 0) > 0));
  await assert.rejects(async () => save(root, { config: rest({ parallel: 0 }), agents: agentsText, expectedConfigHash: hash }),
    (error: any) => error.code === 'invalid_input' && error.issues?.some((issue: { path: string }) => issue.path === 'limits.parallel'));
  await assert.rejects(save(root, { config: rest({ parallel: 3 }), agents: agentsText, expectedConfigHash: '0'.repeat(64) }),
    (error: any) => error.code === 'conflict' && error.status === 409);
  assert.equal(file(root), CONFIG);
});

test('HTTP reads and saves the server settings against the config.yaml hash', async t => {
  const { root } = setup(t);
  const server = await startServer(root, 0);
  try {
    const got = await (await fetch(new URL('/api/commands/config/get', server.url))).json() as { hash: string; agentsText: string };
    const post = (expectedConfigHash: string, stacks = {}) => httpStatus(new URL('/api/commands/config/set', server.url), { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: stringify({ limits: { ...limits, parallel: 5 }, ...stacks }), agents: got.agentsText, expectedConfigHash }) });
    for (const key of ['aiStack', 'coordinatorAiStack']) {
      assert.equal(await post(got.hash, { [key]: [{ agent: 'claude', values: { model: 'unoffered' } }] }), 400);
    }
    assert.ok(Object.hasOwn(got, 'modelLists'));
    const inspected = await (await fetch(new URL('/api/commands/config/inspect', server.url))).json() as object;
    assert.ok(!Object.hasOwn(inspected, 'modelLists'));
    assert.equal(await post(got.hash), 200);
    assert.equal(await post(got.hash), 409);
    readControl(root, db => {
      const file = db.prepare("SELECT result_json AS json FROM file_operations WHERE destination_path = 'config.yaml' ORDER BY rowid DESC LIMIT 1").get();
      const cli = db.prepare("SELECT response_json AS json FROM cli_operations WHERE operation = 'config.set' AND status = 200 LIMIT 1").get();
      for (const receipt of [file, cli]) {
        assert.equal(typeof receipt?.json, 'string');
        assert.doesNotMatch(String(receipt!.json), /"modelLists"/);
      }
    });
  } finally { await server.close(); }
});

test('side settings failures keep the missing file or YAML position as machine facts', async t => {
  const { root } = setup(t);
  rmSync(join(root, 'config.yaml'));
  const missing = await readServerSettings(root);
  assert.deepEqual(missing.error?.reason, { kind: 'file_missing', path: 'config.yaml' });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(root, 'config.yaml'), 'agents: [\n');
  const invalid = await readServerSettings(root);
  assert.equal(invalid.error?.reason?.kind, 'config_invalid');
  if (invalid.error?.reason?.kind === 'config_invalid') {
    assert.equal(invalid.error.reason.path, 'config.yaml');
    assert.ok(invalid.error.reason.issues.some(issue => (issue.line ?? 0) > 0 && (issue.column ?? 0) > 0));
  }
});

test('a real stale settings save carries the settings-specific reason and reread policy without writing', async t => {
  const { root } = setup(t);
  const before = await readServerSettings(root);
  const original = file(root);
  await assert.rejects(save(root, { config: rest({ parallel: 3 }), agents: before.agentsText, expectedConfigHash: '0'.repeat(64) }), error => {
    assert.ok(error instanceof Problem);
    assert.deepEqual(errorBody(error), { error: { code: 'conflict', retry: 'reread',
      message: 'Settings changed; reload before retrying', detail: { path: 'config.yaml' }, reason: { kind: 'settings_changed' } } });
    return true;
  });
  assert.equal(file(root), original);
  const saved = await save(root, { config: rest({ parallel: 3 }), agents: before.agentsText, expectedConfigHash: before.hash });
  assert.equal(saved.limits.parallel, 3);
});

test('a different executable cannot prune model choices using the previous executable’s list', async t => {
  const { root } = setup(t);
  const { initializeModelLists, modelListSourceKey, releaseModelLists } =
    await import('@alpacawork/backend/test-dist/agents/model-lists.js');
  const agents = { codex: { command: process.execPath } };
  writeFileSync(join(root, 'config.yaml'), stringify({ agents }));
  const environment = { cwd: root, env: { PATH: '/fixture' } };
  const key = modelListSourceKey('codex', agents.codex, environment);
  const cached = { [key]: {
    models: [{ id: 'alpha', aliases: [], options: {} }],
    recommendedModel: 'alpha', fetchedAt: '2026-12-21T00:00:00.000Z', sources: { cli: 'ok', 'models.dev': 'ok' },
  } };
  writeFileSync(join(root, '.alpacawork', 'agent-model-lists.json'), JSON.stringify(cached));
  await initializeModelLists(root, environment, undefined, agents);
  t.after(() => releaseModelLists(root));
  const before = await readServerSettings(root);
  assert.equal(before.modelLists.codex?.recommendedModel, 'alpha');
  const models = { beta: { effort: 'high', fast: 'fast' } }, initialModel = 'beta';
  const saved = await save(root, {
    config: rest(), expectedConfigHash: before.hash,
    agents: stringify({ agents: { codex: { command: join(root, 'other-codex'), initialModel, models } } }),
  });
  assert.deepEqual(saved.agents.codex?.models, models);
  assert.equal(saved.agents.codex?.initialModel, initialModel);
  assert.deepEqual(saved.modelLists, {});
  const after = await save(root, {
    config: rest(), expectedConfigHash: saved.hash,
    agents: stringify({ agents: { codex: { ...agents.codex, initialModel, models } } }),
  });
  assert.deepEqual(after.agents.codex?.models, {});
  assert.equal(after.agents.codex?.initialModel, initialModel);
});

test('refresh deduplicates PATH and absolute commands and skips unchanged announcements', { skip: process.platform === 'win32' }, async t => {
  const { root } = setup(t);
  const { initializeModelLists, refreshModelLists, releaseModelLists } =
    await import('@alpacawork/backend/test-dist/agents/model-lists.js');
  const executable = join(root, 'agy');
  const log = join(root, 'cli.log'), models = join(root, 'models.tsv');
  const path = join(root, '.alpacawork', 'agent-model-lists.json');
  writeFileSync(executable, '#!/bin/sh\nprintf "1\\n" >> cli.log\n/bin/cat models.tsv\n', { mode: 0o700 });
  writeFileSync(models, 'model-a\tModel A\n');
  const environment = { cwd: root, env: { PATH: root, HOME: root } };
  const agents = { agy: {}, 'agy-alias': { adapter: 'agy' as const, command: executable },
    claude: {} };
  const fetchProvider = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ google: { models: { 'model-a': {} } } }));
  let changes = 0;
  await initializeModelLists(root, environment, () => { changes++; });
  t.after(() => releaseModelLists(root));
  const first = await refreshModelLists(root, agents);
  assert.deepEqual(first.agy, first['agy-alias']);
  assert.equal(readFileSync(log, 'utf8'), '1\n');
  assert.equal(fetchProvider.mock.callCount(), 1);
  const bytes = readFileSync(path, 'utf8');
  assert.equal(Object.keys(JSON.parse(bytes)).length, 1, 'initial bundled profiles are not persisted');
  assert.equal(changes, 1);

  await refreshModelLists(root, agents);
  assert.equal(readFileSync(path, 'utf8'), bytes);
  assert.equal(changes, 1);

  assert.deepEqual(await refreshModelLists(root, {}), {});
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {});
});

test('a failed supplemental source preserves the previous catalogue and launch default', { skip: process.platform === 'win32' }, async t => {
  const { root } = setup(t);
  const { initializeModelLists, refreshModelLists, releaseModelLists } =
    await import('@alpacawork/backend/test-dist/agents/model-lists.js');
  const executable = join(root, 'agy'), models = join(root, 'models.tsv');
  writeFileSync(executable, '#!/bin/sh\n/bin/cat models.tsv\n', { mode: 0o700 });
  writeFileSync(models, 'alpha\tAlpha\nbeta\tBeta\ngamma\tGamma\n');
  let available = true;
  t.mock.method(globalThis, 'fetch', async () => available
    ? Response.json({ google: { models: { alpha: {}, beta: {}, gamma: {} } } })
    : new Response(null, { status: 503 }));
  await initializeModelLists(root, { cwd: root, env: { PATH: root, HOME: root } });
  t.after(() => releaseModelLists(root));
  const agents = { agy: { initialModel: 'beta', models: { alpha: { use: false }, beta: {}, gamma: {} } } };
  const before = (await refreshModelLists(root, agents)).agy!;
  assert.deepEqual(before.models.map(model => model.id), ['alpha', 'beta', 'gamma']);
  assert.ok(before.fetchedAt);

  available = false;
  writeFileSync(models, 'alpha\tAlpha\n');
  const after = (await refreshModelLists(root, agents)).agy!;
  assert.deepEqual(after, { ...before, sources: { cli: 'ok', 'models.dev': 'unavailable' } });
  const offered = selectionOffer(compileAgentSetting('agy', agents.agy, after));
  assert.deepEqual(offered.model?.candidates, ['beta', 'gamma']);
  assert.equal(resolveOfferedSelection(offered).values.model, 'beta');
});

test('switching executables during a refresh acquires the new source on the first request',
  { skip: process.platform === 'win32', timeout: 15_000 }, async t => {
    const { root } = setup(t);
    const { initializeModelLists, refreshModelLists, releaseModelLists } =
      await import('@alpacawork/backend/test-dist/agents/model-lists.js');
    const a = join(root, 'agy-a'), b = join(root, 'agy-b');
    const entered = join(root, 'entered-a'), release = join(root, 'release-a');
    writeFileSync(a, '#!/bin/sh\n: > entered-a\nwhile [ ! -f release-a ]; do /bin/sleep 0.02; done\nprintf "a\\tA\\n"\n', { mode: 0o700 });
    writeFileSync(b, '#!/bin/sh\nprintf "1\\n" >> calls-b\nprintf "b\\tB\\n"\n', { mode: 0o700 });
    t.mock.method(globalThis, 'fetch', async () => Response.json({ google: { models: { a: {}, b: {} } } }));
    await initializeModelLists(root, { cwd: root, env: { PATH: root, HOME: root } });
    t.after(() => releaseModelLists(root));
    let agents = { agy: { command: a } };
    const readCurrent = () => agents;
    const first = refreshModelLists(root, agents, undefined, readCurrent);
    try {
      const deadline = Date.now() + 4_000;
      while (!existsSync(entered) && Date.now() < deadline) await delay(20);
      assert.ok(existsSync(entered), 'the first executable is still running');
      agents = { agy: { command: b } };
      const next = Promise.all([
        refreshModelLists(root, agents, undefined, readCurrent),
        refreshModelLists(root, agents, undefined, readCurrent),
      ]);
      const timer = new AbortController();
      try {
        const results = await Promise.race([next,
          delay(4_000, undefined, { signal: timer.signal }).then(() => assert.fail('the second refresh waited for A'))]);
        for (const result of results) assert.deepEqual(result.agy?.models.map(model => model.id), ['b']);
        assert.equal(readFileSync(join(root, 'calls-b'), 'utf8'), '1\n');
      } finally { timer.abort(); }
    } finally {
      writeFileSync(release, '');
      await first;
    }
    const cached = JSON.parse(readFileSync(join(root, '.alpacawork', 'agent-model-lists.json'), 'utf8'));
    assert.deepEqual(Object.values(cached).map(list => (list as { models: { id: string }[] }).models[0]?.id), ['b']);
  });
