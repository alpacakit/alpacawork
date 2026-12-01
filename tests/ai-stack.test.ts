import assert from 'node:assert/strict';
import { test } from 'node:test';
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
  const sorted = ['claude', 'codex', 'agy', 'claude-chrome', 'pi'];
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
  assert.deepEqual(tasks.map(row => row.agent), ['codex', 'codex', 'claude', 'agy', 'claude-chrome', 'pi']);
  assert.deepEqual(tasks.slice(0, 2).map(row => row.values.model), ['gpt-6.2-astra', 'gpt-6.2-sol']);
  assert.deepEqual(freezeAiStack(custom, tasks[0]!)?.map(row => row.agent), tasks.map(row => row.agent));
  assert.deepEqual(defaultCoordinatorAiStack(custom).map(row => row.agent), ['codex', 'claude', 'agy', 'claude-chrome', 'pi']);
});
