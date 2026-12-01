import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compileAgentSetting } from '@alpacawork/contract';
import { prepareAgentLaunch, prepareCoordinatorLaunch, resolveAgentLaunchArgv } from '@alpacawork/contract/agent-launch';
import { parseAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { aiRows, defaultCoordinatorAiStack, freezeAiStack } from '@alpacawork/backend/test-dist/ai-stack.js';

const config = parseAgentsSettings(`
agents:
  claude:
    params:
      model: [opus, fable]
  codex: {}
aiStack:
  - agent: claude
    values: {model: opus}
  - agent: codex
    values: {}
`);

test('only explicitly named rows can add a model, duplicates are tried once, and stop cuts off configured rows', () => {
  const normal = aiRows(config);
  const named = aiRows(config, [{ agent: 'claude', values: { model: 'fable' } }, { agent: 'claude' }]);
  const stopped = aiRows(config, [{ agent: 'claude', values: { model: 'fable' } }, 'stop'], [{ agent: 'codex' }]);
  assert.deepEqual(normal.map(row => row.agent), ['claude', 'codex']);
  assert.equal(normal[0]!.values.model, 'opus');
  assert.equal(named[1]!.values.model, 'opus');
  assert.deepEqual(freezeAiStack(config, named[0]!, named)?.map(row => [
    row.agent, row.values.model === 'fable',
  ]), [['claude', true], ['claude', false], ['codex', false]]);
  assert.deepEqual(freezeAiStack(config, stopped[0]!, stopped)?.map(row => row.values.model), ['fable']);
});

test('enabled profiles fill both stacks in agent order, with role defaults and configured choices', () => {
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
  assert.deepEqual(aiRows(defaults).map(row => row.agent), sorted);
  assert.deepEqual(defaultCoordinatorAiStack(defaults).map(row => row.agent), sorted);
  assert.deepEqual(aiRows(defaults)[2]?.values, { model: 'gemini-4-hydrogen', effort: 'medium' });
  assert.deepEqual(defaultCoordinatorAiStack(defaults)[2]?.values, { model: 'gemini-4-hydrogen', effort: 'low' });

  const custom = parseAgentsSettings(agents + `
aiStack:
  - {agent: codex, values: {model: gpt-6.2-astra}}
  - {agent: codex, values: {model: gpt-6.2-sol}}
  - {agent: grok, values: {}}
coordinatorAiStack: []
`);
  const tasks = aiRows(custom);
  assert.deepEqual(tasks.map(row => row.agent), ['codex', 'codex', 'claude', 'agy', 'pi', 'claude-chrome']);
  assert.deepEqual(tasks.slice(0, 2).map(row => row.values.model), ['gpt-6.2-astra', 'gpt-6.2-sol']);
  assert.deepEqual(freezeAiStack(custom, tasks[0]!)?.map(row => row.agent), tasks.map(row => row.agent));
  assert.deepEqual(defaultCoordinatorAiStack(custom).map(row => row.agent), ['codex', 'claude', 'agy', 'pi', 'claude-chrome']);
});

test('both roles launch all seven enabled standard agents in product order with role defaults', () => {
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
    [aiRows(configured), prepareAgentLaunch, [], []],
    [defaultCoordinatorAiStack(configured), prepareCoordinatorLaunch, ['--effort', 'low'], ['--thinking', 'low']],
  ] as const) {
    assert.deepEqual(rows.map(row => row.agent), expectedOrder);
    const launches = rows.slice(3).map(row => {
      const compiled = compileAgentSetting(row.agent, configured.agents[row.agent]);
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

test('the OpenCode Go config example selects the role models and their reasoning variants', () => {
  const example = readFileSync(new URL('../docs/opencode-go.yaml', import.meta.url), 'utf8');
  const configured = parseAgentsSettings(example);
  for (const [rows, prepare, model] of [
    [aiRows(configured), prepareAgentLaunch, 'opencode-go/glm-5.3#high'],
    [defaultCoordinatorAiStack(configured), prepareCoordinatorLaunch, 'opencode-go/glm-5.3-flash#low'],
  ] as const) {
    const row = rows[0]!;
    assert.equal(row.agent, 'opencode');
    const compiled = compileAgentSetting(row.agent, configured.agents[row.agent]);
    const { launch } = prepare(compiled, { mode: 'start', path: '/bin', explicit: row.values });
    assert.deepEqual(resolveAgentLaunchArgv(launch, { result: 'result.json' }).slice(1),
      ['opencode', '--model', model, '-o', 'result.json']);
  }
});
