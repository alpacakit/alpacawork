import { writeFixtureModelRoots } from './helpers/model-rules-fixture.ts';
import { fixtureAgentSetting } from './helpers/agent-stub.ts';
import { commandFetch as fetch } from './helpers/command-fetch.ts';
import { httpStatus } from './helpers/http-cli.ts';
import { initializeControlFixture, currentTaskLog } from './helpers/control-fixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { BUNDLED_AGENT_MODELS, DEFAULT_LIMITS, DEFAULT_SCHEMA, serverAgentChoicesSchema, serverSettingsSchema, resolveAgentSelection, type Limits, type Selection } from '@alpacawork/contract';
import { checkAgentsText, configSetInput } from '@alpacawork/contract/config-yaml';
import { RESTORE_HEADER, recoveryIdentitySchema } from '@alpacawork/contract/recovery';
import { Problem, errorBody, parseInput } from '@alpacawork/core';
import { FileWriter } from '@alpacawork/backend/test-dist/raw/storage.js';
import { compileProfile, readAgentsSettings, validateAgentSelection } from '@alpacawork/backend/test-dist/agents-settings.js';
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
    reason: () => 'Set project policy for test', expectedTaskHash: await hash(project) })).task;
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
  const { root } = setup(t, CONFIG.replace('  claude:', '  claude: {}\n  claude-manual:') +
    '  codex: { enabled: false }\n');
  const server = await startServer(root, 0, { scheduleModelRefresh: false });
  try {
    const got = serverSettingsSchema.parse(await (await fetch(new URL('/api/commands/config/get', server.url))).json());
    const post = (expectedConfigHash: string, stacks = {}) => httpStatus(new URL('/api/commands/config/set', server.url), { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: stringify({ limits: { ...limits, parallel: 5 }, ...stacks }), agents: got.agentsText, expectedConfigHash }) });
    for (const key of ['aiStack', 'coordinatorAiStack']) {
      assert.equal(await post(got.hash!, { [key]: [{ agent: 'claude', values: { model: 'unoffered' } }] }), 400);
    }
    assert.deepEqual(got.modelLists, { claude: BUNDLED_AGENT_MODELS.claude, codex: BUNDLED_AGENT_MODELS.codex });
    assert.equal(got.modelLists.claude?.fetchedAt, null);
    assert.deepEqual(got.offers['claude-manual']?.model?.candidates, ['opus', 'sonnet']);
    assert.ok(got.offers.claude?.model?.candidates.includes('opus'));
    const inspected = await (await fetch(new URL('/api/commands/config/inspect', server.url))).json() as object;
    assert.ok(!Object.hasOwn(inspected, 'modelLists'));
    assert.ok(!Object.hasOwn(inspected, 'offers'));
    assert.equal(await post(got.hash!), 200);
    assert.equal(await post(got.hash!), 409);
    readControl(root, db => {
      const file = db.prepare("SELECT result_json AS json FROM file_operations WHERE destination_path = 'config.yaml' ORDER BY rowid DESC LIMIT 1").get();
      const cli = db.prepare("SELECT response_json AS json FROM cli_operations WHERE operation = 'config.set' AND status = 200 LIMIT 1").get();
      for (const receipt of [file, cli]) {
        assert.equal(typeof receipt?.json, 'string');
        assert.doesNotMatch(String(receipt!.json), /"(?:modelLists|offers)"/);
      }
    });
  } finally { await server.close(); }
});

test('config get keeps readable lists but omits offers when the config cannot admit a request', async t => {
  const { root } = setup(t, 'agents:\n  claude: {}\n  codex: { command: relative }\n');
  assert.equal(readAgentsSettings(root).ok, false);
  const settings = await readServerSettings(root);
  assert.equal(settings.hash, null);
  assert.ok(settings.error);
  assert.deepEqual(settings.modelLists, { claude: BUNDLED_AGENT_MODELS.claude });
  assert.deepEqual(settings.offers, {});
});

test('every config offer admits its initial values and every combination of active candidates', async t => {
  const { initializeModelLists, modelListSourceKey, releaseModelLists } =
    await import('@alpacawork/backend/test-dist/agents/model-lists.js');
  const options = (model: string, effort: string, fast = '') => ({
    base: 'a'.repeat(64),
    start: `${model} ${effort} ${fast} -o {result}`,
    resume: `${model} ${effort} ${fast} -o {result} --session {session}`,
  });
  const codex = {
    options: options('--model {model}', '--effort {effort}', '[--fast {fast}]'),
    initialModel: 'alpha',
    models: { alpha: { off: ['high'] }, beta: {}, gamma: {}, delta: { use: false }, epsilon: {} },
  };
  const disabled = { alpha: { use: false }, beta: { use: false }, delta: { use: false }, epsilon: { use: false } };
  const noValidEffort = { adapter: 'codex' as const, options: options('', '--effort {effort}'), models: disabled };
  const agents = {
    codex,
    'no-valid-effort': noValidEffort,
    'no-valid-model': { ...noValidEffort, options: codex.options },
    'disabled-codex': { ...codex, adapter: 'codex', enabled: false },
    pi: { params: { model: ['alpha', 'beta'], effort: ['high'] },
      options: options('--model {model}', '--thinking {effort}'),
      models: { alpha: { off: ['high'] } }, initialModel: 'alpha' },
    'optional-model': { adapter: 'pi', params: { model: ['-', 'beta'], effort: ['-', 'high'] },
      without: { beta: ['effort'] } },
    'unused-model': { adapter: 'pi', options: options('', '[--thinking {effort}]') },
  };
  const { root } = setup(t, stringify({ agents }, { aliasDuplicateObjects: false }));
  const environment = { cwd: root, env: { PATH: root, HOME: root } };
  const list = {
    models: [
      { id: 'alpha', aliases: [], options: { effort: { values: ['high'], recommended: 'high' } } },
      { id: 'beta', aliases: [], options: { effort: { values: ['-', null, 'high', 'low'], recommended: '-' },
        fast: { values: [null, '-', 'fast', 'ultrafast'], recommended: null } } },
      { id: 'gamma', aliases: [], options: { effort: { values: ['-', null], recommended: null } } },
      { id: 'delta', aliases: [], options: { effort: { values: ['high'], recommended: 'high' } } },
      { id: 'epsilon', aliases: [], options: { effort: { values: ['high'], recommended: 'high' },
        fast: { values: ['-', 'fast'], recommended: 'fast' } } },
    ],
    recommendedModel: 'alpha', fetchedAt: '2026-12-21T00:00:00.000Z', sources: { cli: 'ok' },
  };
  writeFileSync(join(root, '.alpacawork', 'agent-cli-model-lists.json'), JSON.stringify({
    [modelListSourceKey('codex', codex, environment)]: list,
  }));
  await initializeModelLists(root, environment);
  t.after(() => releaseModelLists(root));

  const { offers } = await readServerSettings(root);
  const settings = readAgentsSettings(root);
  if (!settings.ok) throw settings.error;
  assert.deepEqual(Object.keys(offers), ['codex', 'pi', 'optional-model', 'unused-model']);
  assert.deepEqual(offers.codex?.model?.candidates, ['beta', 'epsilon']);
  assert.equal(offers.codex?.model?.initial, 'beta');
  assert.deepEqual(offers.codex?.models.beta?.map(option => option.candidates), [['high', 'low'], [null, 'fast', 'ultrafast']]);
  assert.equal(offers.codex?.models.epsilon?.find(option => option.key === 'fast')?.initial, null);
  assert.deepEqual(offers.codex?.models.epsilon?.find(option => option.key === 'fast')?.candidates, [null, 'fast']);
  assert.doesNotThrow(() => validateAgentSelection(settings.config, 'codex', { model: 'epsilon', fast: null }));
  assert.throws(() => validateAgentSelection(settings.config, 'codex', { model: 'epsilon', fast: 'ultrafast' }),
    { reason: { kind: 'invalid_selection', name: 'fast', value: 'ultrafast' } });
  assert.deepEqual(offers.pi?.model?.candidates, ['beta']);
  assert.deepEqual(offers['optional-model']?.model?.candidates, [null, 'beta']);
  assert.equal(offers['optional-model']?.models.beta?.find(option => option.key === 'effort')?.active, false);
  assert.equal(Object.hasOwn(offers['unused-model']!, 'model'), false);
  assert.throws(() => validateAgentSelection(settings.config, 'unused-model', { model: null }),
    { reason: { kind: 'invalid_selection', name: 'model', value: null } });
  assert.throws(() => validateAgentSelection(settings.config, 'disabled-codex', {}),
    { reason: { kind: 'agent_unavailable' } });
  assert.throws(() => resolveAgentSelection(compileProfile(settings.config, 'no-valid-effort')),
    { reason: 'required_option', key: 'effort' });
  assert.throws(() => resolveAgentSelection(compileProfile(settings.config, 'no-valid-model')),
    { reason: 'no_models', key: 'model' });

  for (const name of Object.keys(offers)) {
    const offer = offers[name]!;
    const admit = (selection: Selection) => assert.doesNotThrow(
      () => validateAgentSelection(settings.config, name, selection), `${name}: ${JSON.stringify(selection)}`);
    admit({});
    for (const model of offer.model?.candidates ?? [null]) {
      const selection: Selection = offer.model ? { model } : {};
      const choices = offer.models[model ?? '-']!.filter(option => option.active);
      admit(selection);
      admit({ ...selection, ...Object.fromEntries(choices.map(option => [option.key, option.initial])) });
      const combinations = choices.reduce<Selection[]>((prior, option) =>
        prior.flatMap(base => option.candidates.map(value => ({ ...base, [option.key]: value }))), [selection]);
      for (const combination of combinations) admit(combination);
    }
  }
});

function stubPricing(t: import('node:test').TestContext) {
  const transport = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url: RequestInfo | URL, init?: RequestInit) =>
    String(url) === 'https://ai-gateway.vercel.sh/v1/models'
      ? Promise.resolve(Response.json({ data: [{ id: 'openai/gpt-6.2-sol', pricing: { input: '0.000002' } }] }))
      : transport(url, init));
}

test('config refresh-models returns the same choices as config get', async t => {
  stubPricing(t);
  const { root } = setup(t, 'agents:\n  pi: {}\n  claude: {}\n');
  // The only listed profile has no executable in the isolated PATH.
  const server = await startServer(root, 0, { scheduleModelRefresh: false, agentInspection: { cwd: root, env: { PATH: root, HOME: root } } });
  try {
    const { restoreId } = recoveryIdentitySchema.parse(await (await fetch(new URL('/api/runtime/recovery', server.url))).json());
    const response = await fetch(new URL('/api/commands/config/refresh-models', server.url), { method: 'POST',
      headers: { 'content-type': 'application/json', [RESTORE_HEADER]: restoreId }, body: '{}' });
    assert.equal(response.status, 200);
    const refreshed = serverAgentChoicesSchema.parse(await response.json());
    const { modelLists, offers } = serverSettingsSchema.parse(await (await fetch(new URL('/api/commands/config/get', server.url))).json());
    assert.deepEqual(refreshed, { modelLists, offers });
    assert.equal(modelLists.claude?.fetchedAt, null);
    assert.ok(offers.claude?.model?.candidates.includes('opus'));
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

test('saving after an executable change or a failed refresh keeps unavailable model settings', async t => {
  stubPricing(t);
  const { root } = setup(t);
  const { initializeModelLists, modelListSourceKey, releaseModelLists } =
    await import('@alpacawork/backend/test-dist/agents/model-lists.js');
  const { refreshConfiguredModelLists } = await import('@alpacawork/backend/test-dist/server-settings.js');
  const command = process.execPath;
  const agents = { codex: { command } };
  writeFileSync(join(root, 'config.yaml'), stringify({ agents }));
  const environment = { cwd: root, env: { PATH: root, HOME: root } };
  const key = modelListSourceKey('codex', agents.codex, environment);
  const originalList = {
    models: [{ id: 'alpha', aliases: [], options: {} }],
    recommendedModel: 'alpha', fetchedAt: '2026-12-21T00:00:00.000Z', sources: { cli: 'ok' },
  };
  const cache = join(root, '.alpacawork', 'agent-cli-model-lists.json');
  writeFileSync(cache, JSON.stringify({ [key]: originalList }));
  await initializeModelLists(root, environment);
  try {
    const before = await readServerSettings(root);
    assert.deepEqual(before.modelLists.codex, originalList);
    const models = { alpha: { off: ['ultrafast'] }, beta: { use: false, effort: 'high', fast: 'fast', off: ['low'] } };
    const initialModel = 'beta';
    const written = { command, initialModel, models };
    // A successful list cannot prune a model or an off value when the executable is unchanged.
    const saved = await save(root, {
      config: rest(), expectedConfigHash: before.hash, agents: stringify({ agents: { codex: written } }),
    });
    assert.deepEqual(parse(file(root)).agents.codex, written);
    const switched = { ...written, command: join(root, 'other-codex') };
    const changed = await save(root, {
      config: rest(), expectedConfigHash: saved.hash, agents: stringify({ agents: { codex: switched } }),
    });
    assert.deepEqual(changed.modelLists, { codex: BUNDLED_AGENT_MODELS.codex });
    assert.deepEqual(parse(file(root)).agents.codex, switched);

    const failed = await refreshConfiguredModelLists(root, environment);
    assert.equal(failed.modelLists.codex?.sources.cli, 'unavailable');
    await save(root, {
      config: rest({ parallel: 4 }), expectedConfigHash: changed.hash, agents: changed.agentsText,
    });
    assert.deepEqual(parse(file(root)).agents.codex, switched);
  } finally {
    const { releaseVercelPricing } = await import('@alpacawork/backend/test-dist/agents/vercel-pricing.js');
    await releaseVercelPricing(root);
    await releaseModelLists(root);
  }
});
