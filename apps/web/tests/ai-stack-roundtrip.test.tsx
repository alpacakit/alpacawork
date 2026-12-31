import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiStackPrefix } from '@alpacawork/contract';
import { parse } from 'yaml';
import { writeFixtureAgentConfig } from '../../../tests/helpers/model-rules-fixture.ts';
import { configSetInput } from '@alpacawork/contract/config-yaml';
import { initializeControlFixture } from '../../../tests/helpers/control-fixture.ts';
import { readServerSettings, saveServerSettings } from '@alpacawork/backend/test-dist/server-settings.js';
import { serverAgentDraftSchema, serverAgentsYaml } from '../src/features/panels/server-agent-draft';
import { configYaml, rootChanges, serverDraft } from '../src/features/panels/settings-draft';
import { activeStackRows, moveRow, pinStackOrder, rowChoices, syncAiStacks, writeStack } from '../src/features/panels/ai-stack-draft';
import { beginDraftOptionsEdit, newAgentDraft, updateDraftOptions, type AgentDraft } from '../src/features/panels/agent-settings-draft';
import { optionsBase } from '@alpacawork/contract/agent-adapters';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

/** Saves the Server tab as it was read, changing nothing, the way its Save button does. */
async function saveAsRead(root: string) {
  const read = await readServerSettings(root);
  const draft = serverDraft(read);
  const checked = serverAgentDraftSchema.safeParse(draft);
  expect(checked.success, JSON.stringify(checked.error?.issues)).toBe(true);
  const agents = serverAgentsYaml(draft);
  if (!agents.ok) throw new Error('unreadable agents');
  await saveServerSettings(root, configSetInput.parse({ config: configYaml(draft), agents: agents.value, expectedConfigHash: read.hash }));
  return readServerSettings(root);
}

/** Copilot and Pi at their defaults, and opus, whose launch leaves effort out, chosen with an effort it does not use. */
const claude = { params: { model: ['opus', 'sonnet'], effort: ['low', 'high'] }, without: { opus: ['effort'] } };
const rows = (): AiStackPrefix => [{ agent: 'claude', values: { model: 'opus', effort: 'low' } }, { agent: 'copilot', values: {} }, { agent: 'pi', values: {} }];
function workspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-stack-roundtrip-')));
  roots.push(root);
  initializeControlFixture(root);
  writeFixtureAgentConfig(join(root, 'config.yaml'), { agents: { copilot: {}, pi: {}, claude } }, { tasks: rows(), coordinator: rows() });
  return root;
}
/** The explicit order sent to model rules set. */
const sent = (draft: ReturnType<typeof serverDraft>) => ({
  aiStack: writeStack(draft.aiStack, draft.agents.ok ? draft.agents.value.agents : [], draft.fixed.tasks),
  coordinatorAiStack: writeStack(draft.coordinatorAiStack, draft.agents.ok ? draft.agents.value.agents : [], draft.fixed.coordinator),
});

test('both AI stacks are sent back as they were read, values a model leaves unused included, and a reorder below leaves a row untouched', async () => {
  const root = workspace();
  const read = await readServerSettings(root);
  expect(sent(serverDraft(read))).toMatchObject({ aiStack: read.aiStack, coordinatorAiStack: read.coordinatorAiStack });
  expect(read.coordinatorAiStack![0]).toEqual({ agent: 'claude', values: { model: 'opus', effort: 'low' } });
  const again = await saveAsRead(root);
  expect(again.aiStack).toEqual(read.aiStack);
  expect(again.coordinatorAiStack).toEqual(read.coordinatorAiStack);
  // Only the rows below move: the first is sent as it came.
  const draft = serverDraft(again);
  const moved = { ...draft, coordinatorAiStack: moveRow(draft.coordinatorAiStack, 1, 2) };
  expect((sent(moved).coordinatorAiStack as unknown[])[0]).toEqual(again.coordinatorAiStack![0]);
});

test('a value the agent stops offering, one its model leaves unused, is shown to choose again and is rejected by the order editor while agent settings can still be saved', async () => {
  const root = workspace();
  const read = await readServerSettings(root);
  const draft = serverDraft(read);
  if (!draft.agents.ok) throw new Error('unreadable agents');
  // `low` leaves claude's efforts.
  const agents = { ...draft.agents.value, agents: draft.agents.value.agents.map(agent => agent.name !== 'claude' ? agent
    : { ...agent, params: agent.params.map(row => row.key === 'effort' ? { ...row, values: 'high' } : row) }) };
  const edited = { ...draft, agents: { ok: true as const, value: agents } };
  const claudeDraft = agents.agents.find(agent => agent.name === 'claude')!;
  const row = edited.coordinatorAiStack[0]!;
  expect(rowChoices(claudeDraft, row.values).find(choice => choice.key === 'effort')).toMatchObject({ refused: true, value: 'low', candidates: ['high'] });
  expect(serverAgentDraftSchema.safeParse(edited).success).toBe(false);
  const yaml = serverAgentsYaml(edited);
  if (!yaml.ok) throw new Error('unwritable agents');
  const saved = await saveServerSettings(root, configSetInput.parse({ config: configYaml(edited), agents: yaml.value, expectedConfigHash: read.hash }));
  expect(saved.coordinatorAiStack).toEqual(read.coordinatorAiStack);
});

test('switching off a profile keeps its chosen rows for both roles, including through save and reload', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-stack-disabled-')));
  roots.push(root);
  initializeControlFixture(root);
  const choices = (effort: string): AiStackPrefix => [
    { agent: 'claude', values: { model: 'opus', effort } },
    { agent: 'codex', values: {} },
    { agent: 'claude', values: { model: 'sonnet', effort: 'medium' } },
  ];
  writeFixtureAgentConfig(join(root, 'config.yaml'), { agents: { claude: {}, codex: {} } },
    { tasks: choices('high'), coordinator: choices('low') });
  const read = await readServerSettings(root);
  const draft = serverDraft(read);
  if (!draft.agents.ok) throw new Error('unreadable agents');
  const original = draft.agents.value;
  const switched = { ...original, agents: original.agents.map(agent => agent.name === 'claude' ? { ...agent, enabled: false } : agent) };
  const off = { ...draft, ...syncAiStacks(draft, switched.agents), agents: { ok: true as const, value: switched } };
  expect(serverAgentDraftSchema.safeParse(off).success).toBe(true);
  for (const key of ['aiStack', 'coordinatorAiStack'] as const) {
    expect(activeStackRows(off[key], switched.agents).map(row => row.agent)).toEqual(['codex']);
    expect(activeStackRows(syncAiStacks(off, original.agents)[key], original.agents)).toEqual(draft[key]);
  }
  const agents = serverAgentsYaml(off);
  if (!agents.ok) throw new Error('unwritable agents');
  const saved = await saveServerSettings(root, configSetInput.parse({ config: configYaml(off), agents: agents.value, expectedConfigHash: read.hash }));
  const restored = syncAiStacks(serverDraft(saved), original.agents);
  for (const key of ['aiStack', 'coordinatorAiStack'] as const) {
    expect(restored[key].map(({ agent, values }) => ({ agent, values }))).toEqual(read[key]);
  }
});

test('removing a visible row preserves the disabled profile’s position among the remaining choices', () => {
  const agents = [
    { ...newAgentDraft('claude', 'claude', 'claude'), enabled: false },
    newAgentDraft('codex', 'codex', 'codex'),
    newAgentDraft('agy', 'agy', 'agy'),
  ];
  const before = [
    { id: 'first', agent: 'codex', values: { model: 'gpt-6.2-sol' } },
    { id: 'second', agent: 'codex', values: { model: 'gpt-6.1-terra' } },
    { id: 'disabled', agent: 'claude', values: { model: 'opus' } },
    { id: 'generated', agent: 'agy', values: { model: 'gemini-4-hydrogen' }, automatic: true as const },
  ];
  const active = activeStackRows(before, agents).filter(row => row.id !== 'first');
  expect(pinStackOrder(active, before, agents).map(row => row.id)).toEqual(['second', 'disabled', 'generated']);
});

test('changing the agent in a generated row makes the rows shown the whole order', () => {
  const agents = [newAgentDraft('claude', 'claude', 'claude'), newAgentDraft('codex', 'codex', 'codex')];
  const before = syncAiStacks({ aiStack: [], coordinatorAiStack: [] }, agents);
  const edited = before.aiStack.map(row => row.agent === 'claude' ? { ...row, agent: 'codex', values: {} } : row);
  const after = syncAiStacks({ ...before, aiStack: pinStackOrder(edited, before.aiStack, agents) }, agents);
  expect(after.aiStack.map(row => row.agent)).toEqual(['codex', 'codex']);
  expect(new Set(after.aiStack.map(row => row.id)).size).toBe(2);
});

test('both settings lists follow the enabled agents while the default names none, and keep their automatic rows out of the saved file', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-stack-unsaved-')));
  roots.push(root);
  initializeControlFixture(root);
  writeFixtureAgentConfig(join(root, 'config.yaml'), { agents: { claude: {}, codex: {}, agy: { enabled: false }, grok: {} } },
    { tasks: [], coordinator: [] });
  const read = await readServerSettings(root);
  const draft = serverDraft(read);
  if (!draft.agents.ok) throw new Error('unreadable agents');
  expect(draft.aiStack.map(row => row.agent)).toEqual(['claude', 'codex', 'grok']);
  expect(draft.coordinatorAiStack.map(row => row.agent)).toEqual(['claude', 'codex', 'grok']);
  expect(draft.coordinatorAiStack[0]?.values.effort).toBe('low');

  const agents = draft.agents.value.agents.map(agent => agent.name === 'agy' ? { ...agent, enabled: true } : agent);
  const switched = syncAiStacks(draft, agents);
  expect(switched.aiStack.map(row => row.agent)).toEqual(['claude', 'codex', 'agy', 'grok']);
  expect(switched.coordinatorAiStack.map(row => row.agent)).toEqual(['claude', 'codex', 'agy', 'grok']);
  expect(switched.aiStack[2]?.values).toEqual({ model: 'gemini-4-hydrogen', effort: 'medium' });
  expect(switched.coordinatorAiStack[2]?.values).toEqual({ model: 'gemini-4-hydrogen', effort: 'low' });
  expect(sent({ ...draft, ...switched })).toEqual({ aiStack: [], coordinatorAiStack: [] });
  expect(parse(configYaml(draft))).toEqual({ limits: read.limits });
  expect(rootChanges(read, { ...draft, ...switched })).toEqual([]);

  const saved = await saveAsRead(root);
  expect(saved.aiStack).toEqual([]);
  expect(saved.coordinatorAiStack).toEqual([]);
});

test('a default that names an agent is not filled in with the other enabled agents', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-stack-named-')));
  roots.push(root);
  initializeControlFixture(root);
  writeFixtureAgentConfig(join(root, 'config.yaml'), { agents: { claude: {}, codex: {}, grok: {} } },
    { tasks: [{ agent: 'codex', values: { model: 'gpt-6.3-astra', effort: 'high' } }], coordinator: [] });
  const draft = serverDraft(await readServerSettings(root));
  expect(draft.aiStack.map(row => [row.agent, row.values.model])).toEqual([['codex', 'gpt-6.3-astra']]);
  expect(draft.coordinatorAiStack).toEqual([]);
});

/** An agent's card with its launch options edited as the advanced settings do: `edit` rewrites start and resume. */
function withOptions(card: AgentDraft, adapter: 'claude' | 'copilot', edit: (options: string) => string): AgentDraft {
  const editing = beginDraftOptionsEdit(card, optionsBase(adapter));
  return updateDraftOptions(editing, { ...editing.options!, start: edit(editing.options!.start), resume: edit(editing.options!.resume) });
}

test('a choice taken out of an agent\'s launch options leaves its rows only when saved so, and a value comes back with its choice', async () => {
  // Copilot's options stop naming the model: the rows keep `model: null` while edited, and are saved without it.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-stack-saved-')));
  roots.push(root);
  initializeControlFixture(root);
  const copilot = [{ agent: 'copilot', values: { model: null } }];
  writeFixtureAgentConfig(join(root, 'config.yaml'), { agents: { copilot: {} } }, { tasks: copilot, coordinator: copilot });
  const read = await readServerSettings(root);
  const draft = serverDraft(read);
  if (!draft.agents.ok) throw new Error('unreadable agents');
  expect(draft.coordinatorAiStack[0]!.values).toHaveProperty('model', null);
  const card = draft.agents.value.agents[0]!;
  const edited = { ...draft, agents: { ok: true as const, value: { ...draft.agents.value,
    agents: [withOptions(card, 'copilot', options => options.replace('[-m {model}] ', ''))] } } };
  expect(edited.coordinatorAiStack[0]!.values).toHaveProperty('model', null);
  expect(sent(edited).coordinatorAiStack).toEqual([{ agent: 'copilot', values: {} }]);
  expect(serverAgentDraftSchema.safeParse(edited).success).toBe(true);
  const yaml = serverAgentsYaml(edited);
  if (!yaml.ok) throw new Error('unwritable agents');
  const saved = await saveServerSettings(root, configSetInput.parse({ config: configYaml(edited), agents: yaml.value, expectedConfigHash: read.hash }));
  expect(saved.coordinatorAiStack).toEqual(copilot);

  // Claude's options lose `[--effort {effort}]` while being edited, then get it back: the row's `low` is still there.
  const other = serverDraft(await readServerSettings(workspace()));
  if (!other.agents.ok) throw new Error('unreadable agents');
  const claudeCard = other.agents.value.agents.find(agent => agent.name === 'claude')!;
  const cut = withOptions(claudeCard, 'claude', options => options.replace('[--effort {effort}] ', ''));
  const back = withOptions(cut, 'claude', options => options.replace('[--model {model}] ', '[--model {model}] [--effort {effort}] '));
  for (const agent of [cut, back]) {
    const step = { ...other, agents: { ok: true as const, value: { ...other.agents.value,
      agents: other.agents.value.agents.map(each => each.name === 'claude' ? agent : each) } } };
    expect(step.coordinatorAiStack[0]!.values).toEqual({ model: 'opus', effort: 'low' });
    if (agent === back) expect((sent(step).coordinatorAiStack as unknown[])[0]).toEqual({ agent: 'claude', values: { model: 'opus', effort: 'low' } });
  }
});
