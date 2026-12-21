import { modelListFor, settingAdapter } from '@alpacawork/contract';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { compileAgentSetting, type AiStackPrefix } from '@alpacawork/contract';
import { prepareAgentLaunch, prepareCoordinatorLaunch, resolveAgentLaunchArgv } from '@alpacawork/contract/agent-launch';
import { parseAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { ControlStore } from '@alpacawork/db';
import { ModelRules, defaultCoordinatorAiStack } from '@alpacawork/backend/test-dist/control/model-rules.js';
import { seedModelRoots } from './helpers/model-rules-fixture.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-model-roots-'));
  const store = new ControlStore(root, { busyTimeoutMs: 1_000 }, false, true);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return store;
}

function plan(store: ControlStore, config: ReturnType<typeof parseAgentsSettings>, prefix?: AiStackPrefix) {
  return new ModelRules(store.connection, config).select({ project: null, key: { coordinator: false, work: null, target: null }, prefix }).rows;
}

const config = parseAgentsSettings(`
agents:
  claude:
    params:
      model: [opus, fable]
  codex: {}
`);

test('explicit rows add models, identical launches are tried once, and stop cuts off the workspace order', t => {
  const store = fixture(t);
  seedModelRoots(store.connection, { tasks: [{ agent: 'claude', values: { model: 'opus' } }, { agent: 'codex' }] });
  const named = [{ agent: 'claude', values: { model: 'fable' } }, { agent: 'claude' }] as const;
  assert.deepEqual(plan(store, config).map(row => row.agent), ['claude', 'codex']);
  assert.deepEqual(plan(store, config, [...named]).map(row => [row.agent, row.values.model === 'fable']),
    [['claude', true], ['claude', false], ['codex', false]]);
  assert.deepEqual(plan(store, config, [named[0], 'stop']).map(row => row.values.model), ['fable']);
});

test('enabled profiles fill both stacks in agent order, with role defaults and configured choices', t => {
  const store = fixture(t);
  const agents = `
agents:
  claude: {}
  claude-chrome: {adapter: claude}
  codex: {}
  agy: {}
  grok: {enabled: false}
  pi: {}
`;
  const defaults = parseAgentsSettings(agents);
  const sorted = ['claude', 'codex', 'agy', 'pi', 'claude-chrome'];
  assert.deepEqual(plan(store, defaults).map(row => row.agent), sorted);
  assert.deepEqual(defaultCoordinatorAiStack(store.connection, defaults).map(row => row.agent), sorted);
  assert.deepEqual(plan(store, defaults)[2]?.values, { model: 'gemini-4-hydrogen', effort: 'medium' });
  assert.deepEqual(defaultCoordinatorAiStack(store.connection, defaults)[2]?.values, { model: 'gemini-4-hydrogen', effort: 'low' });

  seedModelRoots(store.connection, { tasks: [
    { agent: 'codex', values: { model: 'gpt-6.3-astra' } },
    { agent: 'codex', values: { model: 'gpt-6.2-sol' } },
    { agent: 'grok', values: {} },
  ], coordinator: [] });
  const tasks = plan(store, defaults);
  assert.deepEqual(tasks.map(row => row.agent), ['codex', 'codex', 'claude', 'agy', 'pi', 'claude-chrome']);
  assert.deepEqual(tasks.slice(0, 2).map(row => row.values.model), ['gpt-6.3-astra', 'gpt-6.2-sol']);
  const coordinator = defaultCoordinatorAiStack(store.connection, defaults);
  assert.deepEqual(coordinator.map(row => row.agent), tasks.map(row => row.agent));
  assert.deepEqual(coordinator.slice(0, 2).map(row => row.values.model), ['gpt-6.3-astra', 'gpt-6.2-sol']);
});

test('both roles launch all seven enabled standard agents in product order with role defaults', t => {
  const store = fixture(t);
  const configured = parseAgentsSettings(`
agents:
  opencode: {}
  pi: {}
  grok: {}
  agy: {}
  copilot: {}
  codex: {}
  claude: {}
`);
  const expectedOrder = ['claude', 'codex', 'agy', 'grok', 'copilot', 'pi', 'opencode'];
  for (const [rows, prepare, grokEffort, piEffort] of [
    [plan(store, configured), prepareAgentLaunch, [], []],
    [defaultCoordinatorAiStack(store.connection, configured), prepareCoordinatorLaunch, ['--effort', 'low'], ['--thinking', 'low']],
  ] as const) {
    assert.deepEqual(rows.map(row => row.agent), expectedOrder);
    const launches = rows.slice(3).map(row => {
      const compiled = compileAgentSetting(row.agent, configured.agents[row.agent], modelListFor({}, row.agent, settingAdapter(row.agent, configured.agents[row.agent])!));
      const { launch } = prepare(compiled, { mode: 'start', path: '/bin', explicit: row.values });
      return resolveAgentLaunchArgv(launch, { result: 'result.json' }).slice(1);
    });
    assert.deepEqual(launches, [
      ['grok', '--model', 'grok-4.7', ...grokEffort, '-o', 'result.json'],
      ['copilot', '-o', 'result.json'],
      ['pi', ...piEffort, '-o', 'result.json'],
      ['opencode', '-o', 'result.json'],
    ]);
  }
});

test('the OpenCode Go config example selects the role models and their reasoning variants', t => {
  const store = fixture(t);
  const example = readFileSync(new URL('../docs/opencode-go.yaml', import.meta.url), 'utf8');
  const configured = parseAgentsSettings(example);
  seedModelRoots(store.connection, { coordinator: [{ agent: 'opencode', values: { model: 'opencode-go/glm-5.3-flash#low' } }] });
  for (const [rows, prepare, model] of [
    [plan(store, configured), prepareAgentLaunch, 'opencode-go/glm-5.3#high'],
    [defaultCoordinatorAiStack(store.connection, configured), prepareCoordinatorLaunch, 'opencode-go/glm-5.3-flash#low'],
  ] as const) {
    const row = rows[0]!;
    assert.equal(row.agent, 'opencode');
    const compiled = compileAgentSetting(row.agent, configured.agents[row.agent], modelListFor({}, row.agent, settingAdapter(row.agent, configured.agents[row.agent])!));
    const { launch } = prepare(compiled, { mode: 'start', path: '/bin', explicit: row.values });
    assert.deepEqual(resolveAgentLaunchArgv(launch, { result: 'result.json' }).slice(1),
      ['opencode', '--model', model, '-o', 'result.json']);
  }
});
