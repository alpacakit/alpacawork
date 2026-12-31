import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, within } from '@testing-library/react';
import { parse, stringify } from 'yaml';
import { AGENT_ADAPTERS, optionsBase } from '@alpacawork/contract/agent-adapters';
import type { AgentModelLists } from '@alpacawork/contract';
import { i18n, startI18n } from '@alpacawork/i18n';
import { AgentModelSettings } from '../src/features/panels/AgentModelSettings';
import { serverAgentsYaml } from '../src/features/panels/server-agent-draft';
import { changeModel, isNewModel } from '../src/features/panels/agent-model-draft';
import { defaultAgentSetting } from '../../../tests/helpers/agent-settings.ts';
import { agentOptionsVersion } from '../src/features/panels/agent-options-version';
import { optionPartText } from '../src/features/panels/agent-options-display';
import { parseLaunchOptions } from '@alpacawork/contract/launch-options';
import { withFirstAgent } from '../src/features/panels/agent-settings-order';
import { withCommand } from '../src/features/panels/agent-status';
import { agentOffer, beginDraftOptionsEdit, changedAgents, editModelList, followModelList, followsDefaultEnv, followsDefaultParam, newAgentDraft, readableOffer, readAgentsDraft,
  resetDraftEnv, resetDraftOptions, unusedParamReason,
  updateDraftOptions, isOptionalDraftParam, validateAgentsDraft, writeAgentsDraft, type AgentsDraft, type DraftResult } from '../src/features/panels/agent-settings-draft';

function value<T>(result: DraftResult<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}
const base = 'a'.repeat(64); // A test digest supplied by the integration boundary, never a production fallback.
const input = `# agents comment
pi: # profile comment
  params: # params comment
    model: [model-with-effort, fixed-first, fixed-second] # choices comment
    effort: [high, low, medium]
  without: # keep model exceptions
    fixed-first: [effort] # exception comment
  env: [SYNTHETIC_KEY]
claude:
  params:
    model: [opus]
    effort: [high, low]
`;

describe('agent form YAML boundary', () => {
  it('derives optional row display before an options base is available', () => {
    expect(isOptionalDraftParam(beginDraftOptionsEdit(newAgentDraft('codex', 'codex', 'a')), 'model')).toBe(true);
  });

  it('counts an agent as changed only while a save would write it differently', () => {
    const before = readAgentsDraft('codex: { command: /usr/bin/true }\nclaude: {}\n');
    const [codex, claude] = value(before).agents as [AgentsDraft['agents'][number], AgentsDraft['agents'][number]];
    const changed = (...agents: AgentsDraft['agents']) => changedAgents(before, { ok: true, value: { ...value(before), agents } });
    expect(changed(withCommand(codex, undefined), claude)).toEqual(['codex']);
    expect(changed(withCommand(withCommand(codex, undefined), '/usr/bin/true'), claude)).toEqual([]);
    expect(changed(codex, resetDraftOptions(beginDraftOptionsEdit(claude, base)))).toEqual([]);
    expect(changed(codex, { ...claude, enabled: false })).toEqual(['claude']);
    expect(changed(codex, { ...claude, enabled: true })).toEqual([]);
    expect(changed(codex)).toEqual(['claude']);
    const off = changeModel(claude, 'opus', { use: false });
    expect(changed(codex, off)).toEqual(['claude']);
    expect(changed(codex, changeModel(changeModel(off, 'opus', { use: true }), 'opus', { off: [] }))).toEqual([]);
  });

  it('returns a YAML issue for an unresolved alias instead of throwing', () => {
    expect(readAgentsDraft('codex: *missing\n')).toMatchObject({ ok: false, issues: [expect.objectContaining({ field: 'yaml' })] });
  });

  it('keeps the API agents block and its wrapper comments when editing a typed draft', () => {
    const source = '# server note\nagents: # agents note\n  claude:\n    params:\n      model: [opus]\n      effort: [high]\n';
    const draft = value(readAgentsDraft(source, 'agents'));
    const agent = draft.agents[0]!;
    agent.params[0]!.values = 'opus, sonnet';
    const yaml = value(writeAgentsDraft(draft));
    expect(parse(yaml).agents.claude.params.model).toEqual(['opus', 'sonnet']);
    expect(yaml).toContain('# server note');
    expect(yaml).toContain('# agents note');
  });
  const discovered: AgentModelLists = { codex: {
    models: [{ id: 'current', aliases: [], options: { effort: { values: ['medium'], recommended: 'medium' } } }],
    recommendedModel: 'current', fetchedAt: '2026-12-21T00:00:00.000Z', status: 'ok',
  } };

  const withModels = (...ids: string[]): AgentModelLists => ({
    codex: { ...discovered.codex!, models: ids.map(id => ({ id, aliases: [], options: {} })) },
  });

  it('keeps a temporary missing initial model selected after saving unrelated settings', () => {
    const draft = readAgentsDraft('agents:\n  codex: { initialModel: beta }\n', 'agents', withModels('alpha'));
    const saved = value(serverAgentsYaml({ agents: draft }));
    expect(parse(saved).agents.codex).toEqual({ initialModel: 'beta' });
    const agent = value(readAgentsDraft(saved, 'agents', withModels('alpha', 'beta'))).agents[0]!;
    expect(agentOffer(agent)?.model).toMatchObject({ initial: 'beta', candidates: ['alpha', 'beta'] });
  });

  it('preserves a temporarily absent initial model after a switch edit and marks a later arrival as new', () => {
    const draft = value(readAgentsDraft('agents:\n  codex: { initialModel: beta }\n', 'agents', withModels('alpha', 'other')));
    draft.agents[0] = changeModel(draft.agents[0]!, 'alpha', { use: false });
    const saved = value(serverAgentsYaml({ agents: { ok: true, value: draft } }));
    expect(parse(saved).agents.codex.models).toEqual({ alpha: { use: false }, other: {} });
    const agent = value(readAgentsDraft(saved, 'agents', withModels('alpha', 'other', 'beta', 'recent'))).agents[0]!;
    expect(isNewModel(agent, 'recent')).toBe(true);
    expect(agentOffer(agent)?.model).toMatchObject({ initial: 'beta', candidates: ['other', 'beta', 'recent'] });
  });

  it('acknowledges new models only for the edited profile and preserves registered prices', () => {
    const pricing = { alpha: { standard: [{ minInputTokensInclusive: 0, input: '2.10' }] } };
    const models = { alpha: {}, off: { use: false } };
    const source = stringify({ agents: { codex: { models, pricing }, other: { adapter: 'codex', models }, agy: {} } },
      { aliasDuplicateObjects: false });
    const lists = withModels('alpha', 'off', 'recent');
    lists.other = lists.codex!;
    const draft = value(readAgentsDraft(source, 'agents', lists));
    expect(isNewModel(draft.agents[0]!, 'recent')).toBe(true);
    draft.agents[0]!.initialModel = 'recent';
    const saved = value(writeAgentsDraft(draft));
    const next = value(readAgentsDraft(saved, 'agents', lists));
    expect(isNewModel(next.agents[0]!, 'recent')).toBe(false);
    expect(isNewModel(next.agents[1]!, 'recent')).toBe(true);
    expect(parse(saved).agents).toEqual({
      codex: { initialModel: 'recent', models: { ...models, recent: {} }, pricing },
      other: { adapter: 'codex', models }, agy: {},
    });
  });

  it('registers a Grok price without making the existing models appear new', async () => {
    await startI18n();
    await i18n.changeLanguage('en');
    const model = 'grok-4.7-build-fast';
    const pricing = { [model]: { standard: [{ minInputTokensInclusive: 0, input: '2.10', output: '6.20', cacheRead: '0.50' }] } };
    const draft = value(readAgentsDraft(stringify({ agents: { grok: { pricing } } }), 'agents'));
    const saved = value(writeAgentsDraft(draft));
    expect(parse(saved).agents.grok).toEqual({ pricing });
    const agent = value(readAgentsDraft(saved, 'agents')).agents[0]!;
    const view = render(<AgentModelSettings agent={agent} savedAgent={{}} issues={[]} reported={undefined} onChange={() => {}} onEdit={() => {}} />);
    try {
      expect(view.getByRole('switch', { name: `Use ${model}` }).getAttribute('aria-checked')).toBe('true');
      expect(view.queryByText('New', { exact: true })).toBeNull();
      expect(view.queryByText(/newly listed models? (?:was|were) enabled/)).toBeNull();
    } finally { view.unmount(); }
  });

  it('saves without a pick the hand-kept values no longer offer, and brings it back with the value', () => {
    const source = stringify({ agents: { claude: { params: { model: ['opus', 'sonnet'], effort: ['high', 'low'] },
      initialModel: 'opus', models: { opus: { effort: 'high', off: ['low'] } } } } });
    const draft = value(readAgentsDraft(source, 'agents'));
    const agent = draft.agents[0]!;
    const efforts = (values: string) => ({ ...agent, params: agent.params.map(row => row.key === 'effort' ? { ...row, values } : row) });
    const saved = (edited: typeof agent) => parse(value(serverAgentsYaml({ agents: { ok: true, value: { ...draft, agents: [edited] } } }))).agents.claude;
    expect(saved(efforts('medium'))).toMatchObject({ params: { effort: ['medium'] }, initialModel: 'opus' });
    expect(JSON.stringify(saved(efforts('medium')).models ?? {})).not.toMatch(/high|low/);
    expect(saved(efforts('high, low')).models).toEqual({ opus: { effort: 'high', off: ['low'] } });
    // A pick a save leaves out is no change either.
    const before = { ...draft, agents: [{ ...efforts('medium'), models: undefined }] };
    expect(changedAgents({ ok: true, value: before }, { ok: true, value: { ...draft, agents: [efforts('medium')] } })).toEqual([]);
  });

  it('drops what a removed model held, and keeps the others’', () => {
    const agent = value(readAgentsDraft(stringify({ claude: { params: { model: ['opus', 'sonnet'], effort: ['high', 'low'] },
      without: { sonnet: ['effort'] }, initialModel: 'sonnet', models: { opus: { effort: 'high' }, sonnet: { off: ['low'] } },
      context: { opus: { window: 1000 }, sonnet: { window: 2000 } } } }))).agents[0]!;
    const left = editModelList(agent, ['opus']);
    expect(left.without).toBeUndefined();
    expect(validateAgentsDraft({ source: '{}', agents: [left] })).toEqual([]);
    expect(left).toMatchObject({ models: { opus: { effort: 'high' } } });
    expect(left.context).toEqual({ opus: { window: 1000 } });
    expect(left.initialModel).toBeUndefined();
    expect(left.models).not.toHaveProperty('sonnet');
  });

  it('writes “no model named” first wherever it was added, and lists it as a row that can be taken out', async () => {
    await startI18n();
    await i18n.changeLanguage('en');
    const agent = value(readAgentsDraft('claude: { params: { model: [opus, sonnet], effort: [high] } }')).agents[0]!;
    const added = editModelList(agent, ['opus', 'sonnet', '-']);
    expect(validateAgentsDraft({ source: '{}', agents: [added] })).toEqual([]);
    expect(readableOffer(added)?.model?.candidates).toEqual([null, 'opus', 'sonnet']);
    const changed = vi.fn();
    const view = render(<AgentModelSettings agent={added} issues={[]} reported={undefined} onChange={changed} onEdit={() => {}} />);
    try {
      fireEvent.click(view.getByRole('button', { name: 'Remove Unspecified from the list' }));
      expect(document.activeElement).toBe(view.getByRole('button', { name: 'Expand opus' }));
      expect(readableOffer(changed.mock.lastCall![0])?.model?.candidates).toEqual(['opus', 'sonnet']);
      changed.mockClear();
      fireEvent.click(view.getByRole('button', { name: 'Resume automatic updates' }));
      expect(changed).not.toHaveBeenCalled();
      fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: 'Resume automatic updates' }));
      expect(changed.mock.lastCall![0]).toEqual(followModelList(added));
    } finally { view.unmount(); }
  });

  it('goes back to the followed list with nothing of the hand-kept one left behind', () => {
    const source = stringify({ agents: { codex: { params: { model: ['current', 'mine'], effort: ['high'], extra: ['one'] },
      without: { mine: ['effort'] }, initialModel: 'mine', models: { mine: { off: [] } }, env: ['SYNTHETIC_KEY'] } } });
    const draft = value(readAgentsDraft(source, 'agents', discovered));
    const followed = value(serverAgentsYaml({ agents: { ok: true, value: { ...draft, agents: [followModelList(draft.agents[0]!)] } } }));
    expect(parse(followed).agents.codex).toEqual({ env: ['SYNTHETIC_KEY'] });
    expect(agentOffer(value(readAgentsDraft(followed, 'agents', discovered)).agents[0]!)?.model?.candidates).toEqual(['current']);
  });

  it('reads what an agent offers once for a draft, and anew for an edited one', () => {
    const agent = value(readAgentsDraft('claude: { params: { model: [opus, sonnet], effort: [high] } }')).agents[0]!;
    expect(agentOffer(agent)).toBe(agentOffer(agent));
    expect(agentOffer(editModelList(agent, ['haiku']))?.model?.candidates).toEqual(['haiku']);
    expect(agentOffer(agent)?.model?.candidates).toEqual(['opus', 'sonnet']);
  });

  it('keeps the models readable while another field of the agent is wrong', () => {
    const agent = value(readAgentsDraft('claude: { params: { model: [opus, sonnet], effort: [high] } }')).agents[0]!;
    const broken = { ...agent, env: ['CODEX_HOME', 'CODEX_HOME'], options: { base, start: '[', resume: '[' },
      params: agent.params.map(row => row.key === 'effort' ? { ...row, values: 'high,,high' } : row) };
    expect(agentOffer(broken)).toBeNull();
    expect(readableOffer(broken)?.model?.candidates).toEqual(['opus', 'sonnet']);
    // Options that do not read take only themselves out: the exceptions written for a model still hold.
    const excepted = readableOffer({ ...broken, without: { sonnet: ['effort'] } });
    expect(excepted?.models.opus!.some(choice => choice.key === 'effort' && choice.active)).toBe(true);
    expect(excepted?.models.sonnet!.some(choice => choice.key === 'effort' && choice.active)).toBe(false);
  });

  it('offers the replacement executable’s models after saving a command-only edit', () => {
    const draft = value(readAgentsDraft('agents:\n  codex: { command: /mock/a }\n', 'agents', withModels('only-a')));
    draft.agents[0]!.command = '/mock/b';
    const saved = value(serverAgentsYaml({ agents: { ok: true, value: draft } }));
    expect(parse(saved).agents.codex).toEqual({ command: '/mock/b' });
    const agent = value(readAgentsDraft(saved, 'agents', withModels('only-b'))).agents[0]!;
    expect(agentOffer(agent)?.model?.candidates).toEqual(['only-b']);
  });

  it('keeps settings for missing models and values when saving a listed model edit', () => {
    const codex = { initialModel: 'retired', models: {
      retired: { use: false, effort: 'high', fast: 'fast', off: ['low'] },
      current: { off: ['ultrafast'] },
    } };
    const draft = value(readAgentsDraft(stringify({ agents: { codex } }), 'agents', discovered));
    const changed = changeModel(draft.agents[0]!, 'current', { effort: 'medium' });
    const saved = value(serverAgentsYaml({ agents: { ok: true, value: { ...draft, agents: [changed] } } }));
    expect(parse(saved)).toEqual({ agents: { codex: {
      initialModel: 'retired', models: { retired: codex.models.retired, current: { off: ['ultrafast'], effort: 'medium' } },
    } } });
  });

  it('keeps written candidate lists manual while resetting the environment to follow defaults', () => {
    const source = '# workspace note\ncodex: # profile note\n  enabled: true\n  params:\n    model: [gpt-6.1-sol] # model note\n    effort: [high, low, medium, xhigh, max, ultra]\n  env: []\n';
    const draft = value(readAgentsDraft(source));
    const agent = draft.agents[0]!;
    const model = agent.params.find(row => row.key === 'model')!;
    const effort = agent.params.find(row => row.key === 'effort')!;
    // Written down, even a value equal to the default no longer follows it.
    expect(followsDefaultParam(agent, effort)).toBe(false);
    expect(followsDefaultParam(agent, model)).toBe(false);
    expect(followsDefaultEnv(agent)).toBe(false);
    const written = value(writeAgentsDraft(draft));
    const params = { model: ['gpt-6.1-sol'], effort: ['high', 'low', 'medium', 'xhigh', 'max', 'ultra'] };
    expect(parse(written)).toEqual({ codex: { params, env: [] } });
    for (const comment of ['workspace note', 'profile note', 'model note']) expect(written).toContain(`# ${comment}`);
    const reset = resetDraftEnv(agent);
    expect(followsDefaultEnv(reset)).toBe(true);
    expect(followsDefaultParam(reset, reset.params.find(row => row.key === 'model')!)).toBe(false);
    expect(parse(value(writeAgentsDraft({ ...draft, agents: [reset] })))).toEqual({ codex: { params } });
  });
  it('writes new overrides in block style and keeps an existing populated flow map inline', () => {
    const draft = value(readAgentsDraft('agents:\n  claude: {}\n  codex: { env: [EXISTING_KEY] }\n', 'agents'));
    for (const agent of draft.agents) agent.env = [`${agent.name.toUpperCase()}_KEY`];
    const yaml = value(writeAgentsDraft(draft));
    expect(yaml).toMatch(/^  claude:\n    env:\n      - CLAUDE_KEY$/m);
    expect(yaml).toMatch(/^  codex: \{.*env:.*CODEX_KEY.*\}$/m);
    expect(parse(yaml)).toEqual({ agents: { claude: { env: ['CLAUDE_KEY'] }, codex: { env: ['CODEX_KEY'] } } });
  });
  it('preserves comments, model exceptions and candidate order while writing default rows in adapter order', () => {
    const draft = value(readAgentsDraft(input));
    const agent = draft.agents[0]!;
    const edited = { ...agent, enabled: false, params: [...agent.params].reverse().map(row => row.key === 'effort' ? { ...row, values: 'medium, high, low' } : row) };
    const source = value(writeAgentsDraft({ ...draft, agents: [draft.agents[1]!, edited] }));
    expect(Object.keys(parse(source))).toEqual(['claude', 'pi']);
    expect(Object.keys(parse(source).pi.params)).toEqual(['model', 'effort']);
    expect(parse(source).pi.params.effort).toEqual(['medium', 'high', 'low']);
    expect(parse(source).pi.without).toEqual({ 'fixed-first': ['effort'] });
    for (const comment of ['agents comment', 'profile comment', 'params comment', 'choices comment', 'keep model exceptions', 'exception comment']) expect(source).toContain(`# ${comment}`);
    expect(draft.source).toBe(input);
  });

  it('keeps comments on renamed profiles and added row keys', () => {
    const draft = value(readAgentsDraft(`custom: # alias
  adapter: codex
  params:
    model: [gpt-6.1-sol]
    effort: [high]
    fast: ['-', fast]
    extra: [one] # custom row
`));
    const agent = draft.agents[0]!;
    const changed = { ...agent, name: 'renamed', params: agent.params.map(row => row.key === 'extra' ? { ...row, key: 'verbosity', values: 'low, medium' } : row) };
    const source = value(writeAgentsDraft({ ...draft, agents: [changed] }));
    expect(parse(source).renamed.params.verbosity).toEqual(['low', 'medium']);
    expect(source).toContain('# alias'); expect(source).toContain('# custom row');
    expect(parse(source).renamed.params.extra).toBeUndefined();
  });

  it('keeps each row’s values and comments when two extra keys are swapped', () => {
    const draft = value(readAgentsDraft('codex:\n  params:\n    model: [gpt-6.1-sol]\n    effort: [high]\n    fast: [fast]\n    aa: [first] # keep first\n    bb: [second] # keep second\n'));
    const agent = draft.agents[0]!;
    const swapped = { ...agent, params: agent.params.map(row => row.key === 'aa' ? { ...row, key: 'bb' } : row.key === 'bb' ? { ...row, key: 'aa' } : row) };
    const source = value(writeAgentsDraft({ ...draft, agents: [swapped] }));
    expect(parse(source).codex.params).toMatchObject({ bb: ['first'], aa: ['second'] });
    expect(source).toMatch(/bb:.*# keep first/);
    expect(source).toMatch(/aa:.*# keep second/);
    const renamedAndAdded = { ...agent, params: [
      ...agent.params.map(row => row.key === 'aa' ? { ...row, key: 'cc' } : row),
      { id: 'new-aa', key: 'aa', values: 'third' },
    ] };
    const reused = value(writeAgentsDraft({ ...draft, agents: [renamedAndAdded] }));
    expect(parse(reused).codex.params).toMatchObject({ cc: ['first'], aa: ['third'] });
    expect(reused).toMatch(/cc:.*# keep first/);
  });

  it('adds complete new option variables once, preserves existing rows and reports unused status', () => {
    const agent = value(readAgentsDraft('codex: { params: { model: [synthetic-model], effort: [high] } }')).agents[0]!;
    agent.id = 'codex';
    const edited = updateDraftOptions(agent, { base,
      start: AGENT_ADAPTERS.codex.options.start + ' [-c model_verbosity={verbosity}] [--new {custom}]',
      resume: AGENT_ADAPTERS.codex.options.resume + ' [--verbose {verbosity}] [--session {session}] {reserved',
    });
    expect(edited.params.slice(agent.params.length).map(row => row.key)).toEqual(['verbosity', 'custom']);
    expect(updateDraftOptions(edited, edited.options!).params).toEqual(edited.params);
    expect(unusedParamReason(edited, 'verbosity')).toBeNull();
    const noReference = updateDraftOptions(edited, { base, ...AGENT_ADAPTERS.codex.options });
    expect(noReference.params).toEqual(edited.params);
    expect(unusedParamReason(noReference, 'verbosity')).toBe('options');
    expect(unusedParamReason(resetDraftOptions(noReference), 'verbosity')).toBe('adapter');
    expect(unusedParamReason(agent, 'model')).toBeNull();
  });

  it('maps shared validation errors to candidate rows, keys, option modes and environment names', () => {
    const agent = value(readAgentsDraft('codex: { params: { model: [synthetic-model], effort: [high] } }')).agents[0]!;
    agent.id = 'codex';
    const draft: AgentsDraft = { source: '{}', agents: [{ ...agent, env: ['CODEX_HOME'],
      params: [...agent.params.map(row => row.key === 'model' ? { ...row, values: 'one,,one' } : row),
        { id: 'reserved-row', key: 'session', values: 'bad' }],
      options: { base, start: '{model} [', resume: AGENT_ADAPTERS.codex.options.resume } }] };
    const errors = validateAgentsDraft(draft);
    expect(errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ agentId: 'codex', rowId: agent.params[0]!.id, field: 'values', index: 1 }),
      expect.objectContaining({ rowId: 'reserved-row', field: 'key' }),
    ]));
    // A malformed record key blocks contextual refinement in Zod. Fix it and test the mode error separately.
    const corrected = { ...draft, agents: [{ ...draft.agents[0]!, params: agent.params }] };
    expect(validateAgentsDraft(corrected)).toEqual(expect.arrayContaining([expect.objectContaining({ agentId: 'codex', field: 'start' }), expect.objectContaining({ field: 'env' })]));
    expect(writeAgentsDraft(draft).ok).toBe(false);
  });

  it('defers errors derived from unreadable candidate values while retaining independent errors', () => {
    const agent = { ...value(readAgentsDraft(input)).agents[1]!, without: { 'claude-fable-5-1': ['effort'] } };
    const candidates = (model: string, effort = 'high, low') => ({ ...agent, params: agent.params.map(row =>
      row.key === 'model' ? { ...row, values: model } : row.key === 'effort' ? { ...row, values: effort } : row) });
    const draft = (edited: typeof agent): AgentsDraft => ({ source: '{}', agents: [edited] });
    const unreadable = candidates('opus,,claude-fable-5-1', 'high,,low');
    const issues = validateAgentsDraft(draft(unreadable));
    expect(issues).toHaveLength(2);
    for (const row of unreadable.params.filter(row => row.key === 'model' || row.key === 'effort'))
      expect(issues).toContainEqual(expect.objectContaining({ rowId: row.id, field: 'values' }));
    expect(writeAgentsDraft(draft(unreadable)).ok).toBe(false);
    const independent = { ...unreadable, options: { base, start: '[', resume: AGENT_ADAPTERS.claude.options.resume } };
    expect(validateAgentsDraft(draft(independent))).toContainEqual(expect.objectContaining({ field: 'start' }));
    expect(validateAgentsDraft(draft(candidates('opus, claude-fable-5-1')))).toEqual([]);
    for (const effort of ['high, low', 'high,,low'])
      expect(validateAgentsDraft(draft(candidates('opus', effort)))).toContainEqual(expect.objectContaining({ field: 'without' }));
  });

  it('refuses duplicate rows/names and maps invalid profile names without silently overwriting input', () => {
    const agent = value(readAgentsDraft('codex: { params: { model: [synthetic-model], effort: [high] } }')).agents[0]!;
    agent.id = 'codex';
    expect(validateAgentsDraft({ source: '{}', agents: [{ ...agent, params: [...agent.params, { id: 'duplicate', key: 'model', values: 'another' }] }] }))
      .toContainEqual(expect.objectContaining({ rowId: 'duplicate', field: 'key' }));
    expect(validateAgentsDraft({ source: '{}', agents: [agent, { ...agent, id: 'another' }] }))
      .toContainEqual(expect.objectContaining({ agentId: 'another', field: 'name' }));
    expect(validateAgentsDraft({ source: '{}', agents: [{ ...agent, name: 'Bad name', adapter: 'codex' }] }))
      .toContainEqual(expect.objectContaining({ agentId: 'codex', field: 'name' }));
    expect(readAgentsDraft('claude: [')).toMatchObject({ ok: false });
  });

  it('restores defaults by deleting options while preserving params, without and comments', () => {
    const params = { model: ['fixed-first'], effort: ['low'] }, without = { 'fixed-first': ['effort'] };
    const config = { pi: { ...defaultAgentSetting('pi'), params, without,
      options: { base, ...AGENT_ADAPTERS.pi.options, start: `${AGENT_ADAPTERS.pi.options.start} --fixture` } } };
    const draft = value(readAgentsDraft(stringify(config)));
    const agent = draft.agents[0]!;
    const reset = resetDraftOptions(agent);
    const source = value(writeAgentsDraft({ ...draft, agents: [reset] }));
    expect(parse(source).pi).toEqual({ params, without });
    expect(reset.params).toEqual(agent.params); expect(reset.without).toEqual(agent.without);
    expect(reset.options).toBeUndefined(); expect(agent.options).toBeDefined();
  });

  it('retains paths for hidden without errors and references to a deleted row', () => {
    const agent = newAgentDraft('pi', 'pi', 'pi');
    const broken = { ...agent,
      params: agent.params.map(row => row.key === 'model' ? { ...row, values: 'fixed-first' } : row),
      without: { 'fixed-first': ['custom'] } };
    expect(validateAgentsDraft({ source: '{}', agents: [broken] })).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'without', path: ['pi', 'without', 'fixed-first', 0] }),
      expect.objectContaining({ field: 'key', path: ['pi', 'params', 'custom'] }),
    ]));
  });

  it('shows quoted literals with the same meaning as the launch-options AST', () => {
    for (const source of ['--label "hello world" --literal "[keep]"', '--empty ""', `--quote 'a"b'"'"'c'`, '[--label "two words" --value {model}]']) {
      const ast = parseLaunchOptions(source);
      const preview = ast.map(node => node.kind === 'word' ? node.parts.map(optionPartText).join('')
        : '[' + node.words.map(word => word.parts.map(optionPartText).join('')).join(' ') + ']').join(' ');
      expect(parseLaunchOptions(preview)).toEqual(ast);
    }
  });

  it('uses the contract base for new edits, detects changed defaults, and never saves a missing base', () => {
    const agent = newAgentDraft('claude', 'claude', 'claude');
    const version = agentOptionsVersion(agent);
    const opened = beginDraftOptionsEdit(agent, version.base);
    expect(parse(value(writeAgentsDraft({ source: '{}', agents: [opened] }))).claude).toEqual({});
    const edited = updateDraftOptions(opened, { ...opened.options!, start: opened.options!.start + ' --fixture' });
    expect(parse(value(writeAgentsDraft({ source: '{}', agents: [edited] }))).claude.options.base).toBe(optionsBase('claude'));
    expect(agentOptionsVersion(edited).changed).toBe(false);
    expect(agentOptionsVersion({ ...edited, options: { ...edited.options!, base: '0'.repeat(64) } }).changed).toBe(true);
    const pending = beginDraftOptionsEdit(agent);
    expect(writeAgentsDraft({ source: '{}', agents: [pending] })).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ field: 'base' })]) });
    expect(writeAgentsDraft({ source: '{}', agents: [resetDraftOptions(pending)] }).ok).toBe(true);
  });

  it('picks the first agent by moving it to the top, keeping the others in order and disabled ones disabled', () => {
    const agents = [
      { ...newAgentDraft('grok', 'grok', 'off'), enabled: false },
      newAgentDraft('claude', 'claude', 'first'), newAgentDraft('codex', 'codex', 'last'),
    ];
    const next = withFirstAgent(agents, 'last');
    expect(next.map(agent => agent.id)).toEqual(['last', 'off', 'first']);
    expect(next.find(agent => agent.id === 'off')!.enabled).toBe(false);
    expect(agents.map(agent => agent.id)).toEqual(['off', 'first', 'last']);
  });
});
