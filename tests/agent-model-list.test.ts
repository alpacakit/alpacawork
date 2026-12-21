import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileAgentSetting, agentSettingOverrides, agentSettingSchemaFor, agentSettingShapeSchema, duplicateListedAgent, selectionOffer,
  InvalidAgentSelection, SelectionRequired, resolveOfferedSelection,
  type AgentModelList } from '@alpacawork/contract';
import { prepareAgentLaunch, resolveAgentLaunchArgv } from '@alpacawork/contract/agent-launch';

const fakeList: AgentModelList = {
  recommendedModel: 'preferred', fetchedAt: '2026-12-01T00:00:00.000Z', sources: { cli: 'ok' },
  models: [
    { id: 'alternate', aliases: [], options: { effort: { values: ['low', 'medium'], recommended: 'low' } } },
    { id: 'preferred', aliases: [], options: {
      effort: { values: ['medium', 'high'], recommended: 'medium' },
      fast: { values: ['fast', 'ultrafast'], recommended: null },
    } },
    { id: 'fixed', aliases: [], options: {} },
  ],
};
const offer = (setting: unknown, list = fakeList) => selectionOffer(compileAgentSetting('codex', setting, list));

test('model-specific defaults, availability and resume are resolved in model-first order', () => {
  const offered = offer({ models: { preferred: { effort: 'high', fast: 'fast', off: ['ultrafast'] }, alternate: {}, fixed: {} } });
  assert.deepEqual(resolveOfferedSelection(offered).values, { model: 'preferred', effort: 'high', fast: 'fast' });
  const previous = { model: 'preferred', effort: 'high', fast: 'fast' };
  assert.deepEqual(resolveOfferedSelection(offered, { model: 'alternate' }, previous).effective,
    { model: 'alternate', effort: 'low', fast: null });
  assert.deepEqual(resolveOfferedSelection(offered, { model: 'alternate' }, { effort: 'high' }).effective,
    { model: 'alternate', effort: 'low', fast: null });
  assert.deepEqual(resolveOfferedSelection(offered, { model: 'fixed' }, previous).effective,
    { model: 'fixed', effort: null, fast: null });
  assert.throws(() => resolveOfferedSelection(offered, { model: 'alternate', effort: 'high' }), InvalidAgentSelection);
  assert.throws(() => resolveOfferedSelection(offered, {}, { ...previous, fast: 'ultrafast' }), SelectionRequired);
  assert.throws(() => resolveOfferedSelection(offer({ models: Object.fromEntries(
    fakeList.models.map(({ id }) => [id, { use: false }])) })), InvalidAgentSelection);
});

test('a newly discovered model is offered on a saved profile unless explicitly disabled', () => {
  const setting = { models: { preferred: {}, alternate: { use: false } } };
  assert.deepEqual(offer(setting).model?.candidates, ['preferred', 'fixed']);
  assert.ok(offer({}).model?.candidates.includes('fixed'));
  assert.ok(offer({ models: { ...setting.models, fixed: { use: true } } }).model?.candidates.includes('fixed'));
});

test('a removed initial model falls back until the saved choice becomes available again', () => {
  const setting = { initialModel: 'preferred', models: { preferred: {}, alternate: {} } };
  const reduced = { ...fakeList, models: fakeList.models.slice(0, 1) };
  assert.deepEqual(offer(setting, reduced).model?.candidates, ['alternate']);
  assert.equal(offer(setting, reduced).model?.initial, 'alternate');
  assert.equal(offer(setting).model?.initial, 'preferred');
});

test('effort and fast choices follow the list without changing the saved defaults and exclusions', () => {
  const setting = { initialModel: 'preferred', models: { preferred: { effort: 'high', off: ['ultrafast'] } } };
  const updated = structuredClone(fakeList);
  updated.models[1]!.options.effort!.values = ['medium', 'low'];
  updated.models[1]!.options.fast!.values = ['fast'];
  assert.deepEqual(resolveOfferedSelection(offer(setting, updated)).values, { model: 'preferred', effort: 'medium', fast: null });
  assert.deepEqual(resolveOfferedSelection(offer(setting, updated), { effort: 'low' }).values,
    { model: 'preferred', effort: 'low', fast: null });
  const restored = offer(setting);
  assert.equal(resolveOfferedSelection(restored).values.effort, 'high');
  assert.throws(() => resolveOfferedSelection(restored, { fast: 'ultrafast' }), InvalidAgentSelection);
});

test('a list recommendation never selects fast, leaves omission available and keeps a saved fast choice', () => {
  for (const fast of ['fast', 'ultrafast']) {
    const list = structuredClone(fakeList);
    list.models[1]!.options.fast!.recommended = fast;
    const offered = offer({}, list);
    const choice = offered.models.preferred!.find(option => option.key === 'fast')!;
    assert.equal(choice.initial, null);
    assert.deepEqual(choice.candidates, [null, 'fast', 'ultrafast']);
    const compiled = compileAgentSetting('codex', {}, list);
    const { launch } = prepareAgentLaunch(compiled, { mode: 'start', path: '/synthetic/bin' });
    assert.equal(launch.values.fast, null);
    const argv = resolveAgentLaunchArgv(launch, { result: '/synthetic/result' });
    assert.ok(!argv.some(word => word.startsWith('service_tier')));
    assert.equal(offer({ models: { preferred: { fast } } }, list).models.preferred!.find(option => option.key === 'fast')!.initial, fast);
  }
});

test('duplicating keeps registered prices and preserves the selectable models and their context', () => {
  const pricing = { standard: [{ minInputTokensInclusive: 0, input: '2.10' }] };
  const original = compileAgentSetting('codex', {
    initialModel: 'preferred', models: { preferred: { effort: 'high', fast: 'ultrafast', pricing }, alternate: { effort: 'medium' }, fixed: { use: false, pricing } },
    context: { preferred: { window: 10000 }, fixed: { window: 20000 }, '-': { window: 30000 } },
  }, fakeList);
  const written = duplicateListedAgent(original);
  const copy = compileAgentSetting('codex-custom', written, undefined);
  assert.deepEqual(copy.setting.models?.preferred?.pricing, pricing);
  assert.deepEqual(copy.setting.models?.fixed, { pricing });
  assert.deepEqual(copy.setting.context, { preferred: { window: 10000 }, '-': { window: 30000 } });
  assert.deepEqual(original.setting.context?.fixed, { window: 20000 });
  assert.deepEqual(written.params?.model, ['alternate', 'preferred']);
  const originalOffer = selectionOffer(original), copiedOffer = selectionOffer(copy);
  for (const model of written.params!.model!) {
    const before = resolveOfferedSelection(originalOffer, { model });
    const after = resolveOfferedSelection(copiedOffer, { model });
    assert.deepEqual(after.effective, before.effective);
    assert.deepEqual(after.choices.filter(choice => choice.active).map(choice => [choice.key, new Set(choice.candidates)]),
      before.choices.filter(choice => choice.active).map(choice => [choice.key, new Set(choice.candidates)]));
  }
  assert.ok(agentSettingOverrides('codex', copy.setting).params);
  assert.equal(agentSettingSchemaFor('codex').safeParse({ context: { vanished: { window: 10000 } } }).success, true);
  assert.equal(agentSettingSchemaFor('codex').safeParse({ without: {} }).success, false);
  assert.equal(agentSettingSchemaFor('codex').safeParse({ params: {}, models: { vanished: {} } }).success, false);
});

test('launch options without a model use options from the configured initial model', () => {
  const selected = offer({ initialModel: 'preferred', options: {
    base: 'b'.repeat(64), start: '[-c model_reasoning_effort={effort}] [-c service_tier={fast}] -o {result}',
    resume: '[-c model_reasoning_effort={effort}] [-c service_tier={fast}] -o {result} {session}',
  } });
  assert.equal(selected.model, undefined);
  assert.deepEqual(resolveOfferedSelection(selected).values, { effort: 'medium', fast: null });
  assert.deepEqual(selected.models['-']?.find(choice => choice.key === 'fast')?.candidates, [null, 'fast', 'ultrafast']);
});

test('admission reports an explicitly unspecified required model', () => {
  const offered = offer({});
  assert.throws(() => resolveOfferedSelection(offered, { model: null }), {
    name: 'Error', key: 'model', reason: 'null_required',
  });
  assert.throws(() => resolveOfferedSelection(offered, {}, { model: null }),
    (error: unknown) => error instanceof SelectionRequired && error.problems[0]?.reason === 'null_required');
});

test('manual options only write the params the user provided and initial values must be scalar', () => {
  const input = { params: { effort: ['high'] } };
  assert.deepEqual(agentSettingOverrides('claude', agentSettingSchemaFor('claude').parse(input)), input);
  for (const effort of [true, ['high']])
    assert.equal(agentSettingShapeSchema.safeParse({ models: { opus: { effort } } }).success, false);
});
