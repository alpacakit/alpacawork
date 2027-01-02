import { expect, test } from 'vitest';
import { clearedModelOrder, emptyModelOrder, modelOrderKey, modelRuleId, type ModelRuleView } from '@alpacawork/contract';
import { readServerAgents } from '../src/features/panels/server-agent-draft';
import { rulesUsingAgent } from '../src/features/panels/agent-model-draft';
import { launched } from '../src/features/panels/ai-stack-draft';
import { draftOf, identifyNewWork, modelOrderPreview, modelTable, nextDraftWork, renumberNewWork, sameOrder, serialize, type Draft, type RowDraft } from '../src/features/panels/model-draft';
import { resetModelDrafts, restorationDrafts, stageDrafts, stageModelRemoval, undoStage, type Drafts } from '../src/features/panels/model-settings-stage';

const agentsText = `agents:
  claude:
    params:
      model: [sonnet]
  codex:
    params:
      model: [gpt-6.3-astra]
`;

test('a project inherits the generated default before any model order is saved', () => {
  const agents = readServerAgents(agentsText);
  if (!agents.ok) throw new Error('Invalid agent fixture');
  const table = modelTable([], new Map(), ['P2', null], agents.value.agents);
  const source = table.resolve(modelOrderKey('P2', 'W1'));
  expect(source?.key).toEqual(modelOrderKey(null));
  expect(source?.base).toBeUndefined();
  expect(source?.rows.map(row => row.agent)).toEqual(['claude', 'codex']);
});

test('rows read as a launch reads them: from their own values, their order, then low effort for the input', () => {
  const agents = readServerAgents(`agents:
  claude:
    params:
      model: [sonnet, opus]
      effort: [high, low]
    models:
      opus: { off: [low] }
`);
  if (!agents.ok) throw new Error('Invalid agent fixture');
  const saved = modelOrderKey(null), own = modelOrderKey(null, null, null, true);
  const read = (key: typeof saved, ...values: Record<string, string | null>[]) => {
    const rows = values.map((each, index) => ({ id: `row-${index}`, agent: 'claude', values: each }));
    const table = modelTable([], new Map<string, Draft>([[modelRuleId(key), { ...draftOf(key), rows }]]), [null], agents.value.agents);
    return { table, launches: table.read(key).rows.map(row => launched(agents.value.agents, row)) };
  };
  const at = (effort: string) => ({ model: 'sonnet', effort });
  // The default order keeps its effort; the input takes its AI and model at low.
  const { table } = read(saved, at('high'));
  expect(table.resolve(own)?.rows.map(row => launched(agents.value.agents, row))).toEqual([at('low')]);
  expect(table.resolve(saved)?.rows.map(row => launched(agents.value.agents, row))).toEqual([at('high')]);
  // Rows that come to the same AI for the input are listed once, and copying the followed rows keeps what they launch.
  const twice = read(saved, at('high'), at('low')).table;
  expect(twice.listed(twice.resolve(own)!).map(row => launched(agents.value.agents, row))).toEqual([at('low')]);
  const followed = read(saved, {}, { model: 'opus' }).table.resolve(own)!.rows;
  expect(read(own, ...followed.map(row => row.values)).launches).toEqual(followed.map(row => launched(agents.value.agents, row)));
  // The input's own rows: low when none names an effort, else the one a row of the same model names.
  expect(read(own, { model: 'sonnet' }).launches).toEqual([at('low')]);
  expect(read(own, { model: 'sonnet' }, at('high')).launches).toEqual([at('high'), at('high')]);
  // A row naming no model takes the order's, and one the order makes unusable is refused instead of failing the screen.
  expect(read(own, {}, { model: 'opus' }).launches[0]).toMatchObject({ model: 'opus' });
  expect(read(own, { model: 'opus' }, { effort: 'low' }).launches[1]).toBeNull();
});

test('a work row reads the choices it leaves out from the orders after it, as its launch does', () => {
  const agents = readServerAgents(`agents:
  claude:
    params:
      model: [sonnet, opus]
      effort: [low, medium, high]
`);
  if (!agents.ok) throw new Error('Invalid agent fixture');
  const order = (key: ReturnType<typeof modelOrderKey>, values: Record<string, string>): [string, Draft] =>
    [modelRuleId(key), draftOf(key, undefined, { content: { ...emptyModelOrder, prefix: [{ agent: 'claude', values }] }, state: 'normal', expiresAt: null, trial: null })];
  const row = (work: string, parent: string | null): [string, Draft] => {
    const key = { kind: 'row', project: null, work } as const;
    return [modelRuleId(key), { key, definition: { name: work, description: '', deleted: false, parent } }];
  };
  const effort = (key: ReturnType<typeof modelOrderKey>, ...drafts: [string, Draft][]) =>
    launched(agents.value.agents, modelTable([], new Map(drafts), ['P2', null], agents.value.agents).read(key).rows[0]!)?.effort;
  const work = modelOrderKey(null, 'W1'), child = modelOrderKey(null, 'W2');
  const base = order(modelOrderKey(null), { model: 'opus', effort: 'medium' });
  expect(effort(work, base, row('W1', null), order(work, { model: 'opus' }))).toBe('medium');
  expect(effort(work, base, row('W1', null), order(work, { model: 'sonnet' }))).toBe('low');
  expect(effort(work, base, row('W1', null), order(work, { model: 'opus', effort: 'low' }))).toBe('low');
  // The nearest order after it wins: the parent's over the default's, and the project's default over the global one.
  expect(effort(child, base, row('W1', null), row('W2', 'W1'), order(work, { model: 'opus', effort: 'high' }), order(child, { model: 'opus' }))).toBe('high');
  expect(effort(work, base, order(modelOrderKey('P2'), { model: 'opus', effort: 'high' }), row('W1', null), order(work, { model: 'opus' }))).toBe('high');
});

test('the continuation uses the parent and default orders, and ends at a fixed parent', () => {
  const parent = modelOrderKey(null, 'W1');
  const child = modelOrderKey(null, 'W2');
  const definition = { kind: 'row', project: null, work: 'W2' } as const;
  const edits = new Map<string, Draft>([
    [modelRuleId(definition), { key: definition, definition: { name: 'Build', description: '', deleted: false, parent: 'W1' } }],
    [modelRuleId(parent), draftOf(parent)],
    [modelRuleId(child), draftOf(child)],
  ]);
  const table = modelTable([], edits, [null], []);
  expect(table.continuation(child, table.resolve(child)!).map(order => order.key)).toEqual([parent, modelOrderKey(null)]);
  edits.set(modelRuleId(parent), { ...draftOf(parent), fixed: true });
  const fixed = modelTable([], edits, [null], []);
  expect(fixed.continuation(child, fixed.resolve(child)!).map(order => order.key)).toEqual([parent]);
});

test('the AIs that take over leave out those already tried, and are the enabled agents only while the default names none', () => {
  const agents = readServerAgents(agentsText);
  if (!agents.ok) throw new Error('Invalid agent fixture');
  const work = modelOrderKey(null, 'W1');
  const root = modelOrderKey(null);
  const order = (key: typeof work, content: object) => draftOf(key, undefined, {
    content: { ...emptyModelOrder, ...content }, state: 'normal', expiresAt: null, trial: null });
  const after = (own: object, common: object) => {
    const table = modelTable([], new Map<string, Draft>([[modelRuleId(work), order(work, own)], [modelRuleId(root), order(root, common)]]), [null], agents.value.agents);
    return table.followers(work, table.resolve(work)!).map(({ agent }) => agent);
  };
  const claude = { agent: 'claude', values: { model: 'sonnet' } }, codex = { agent: 'codex', values: { model: 'gpt-6.3-astra' } };
  expect(after({ prefix: [codex] }, { prefix: [claude] })).toEqual(['claude']);
  expect(after({ prefix: [claude] }, { prefix: [claude] })).toEqual([]);
  expect(after({ prefix: [claude] }, {})).toEqual(['codex']);
  expect(after({ prefix: [claude] }, { prefix: [claude, 'stop'] })).toEqual([]);
});

test('two orders are the same only when they also hold for as long, whichever of them ends', () => {
  const order = (more: object = {}) => ({ ...draftOf(modelOrderKey(null), undefined, {
    content: { ...emptyModelOrder, prefix: [{ agent: 'claude' }] } as never, state: 'normal', expiresAt: null, trial: null }), ...more });
  const until = (day: number) => order({ state: 'temporary', until: `2026-12-${day}T00:00:00Z` });
  expect(sameOrder(order(), order(), [])).toBe(true);
  expect(sameOrder(until(18), until(18), [])).toBe(true);
  expect(sameOrder(order(), until(18), [])).toBe(false);
  expect(sameOrder(until(18), order(), [])).toBe(false);
  expect(sameOrder(until(18), until(19), [])).toBe(false);
});

function saved(key: ModelRuleView['key'], content: NonNullable<ModelRuleView['active']>['content']): ModelRuleView {
  const version = { key, content, id: 1, version: 1, state: 'normal', origin: 'user',
    createdAt: '2026-12-21T00:00:00Z', expiresAt: null, returnVersion: null, trial: null, changeId: 'fixture' } as const;
  return { key, active: version, latest: version, activeVersion: 1, latestVersion: 1, expiry: null, unavailable: [], reviewTarget: false };
}

test('the places that use an agent count the default and the coordinator apart, and each place once', () => {
  const order = (...agents: string[]) => ({ ...emptyModelOrder, prefix: agents.map(agent => ({ agent })) });
  const views = [saved(modelOrderKey(null), order('claude', 'codex')), saved(modelOrderKey(null, null, null, true), order('codex')),
    saved(modelOrderKey('P2', 'W1'), order('codex', 'codex')), saved(modelOrderKey(null, 'W2'), order('claude'))];
  expect(rulesUsingAgent(views, 'codex')).toBe(3);
  expect(rulesUsingAgent(views, 'claude')).toBe(2);
  expect(rulesUsingAgent(views, 'grok')).toBe(0);
});

test('resetting a saved row after staging its deletion cancels the dependent removal in a project inside it and preserves prior edits', () => {
  const row = { kind: 'row', project: 'P2', work: 'W1' } as const;
  const override = modelOrderKey('P3', row.work);
  const views = [saved(row, { name: 'Build', description: '', parent: null, deleted: false }),
    saved(override, { ...emptyModelOrder, prefix: [{ agent: 'codex' }] })];
  const prior = draftOf(override, views[1]);
  const drafts = new Map<string, Draft>([[modelRuleId(override), prior]]);
  const stage = stageModelRemoval(row, views, drafts, new Map());
  expect(stage.applied.get(modelRuleId(override))).toMatchObject({ order: { cleared: true } });
  const reset = resetModelDrafts('P2', stage.applied, new Map(), new Map([[modelRuleId(row), stage]]));
  expect([...reset.drafts.values()]).toEqual([prior]);
});

test('a child previews the inherited candidate after clearing a project parent order', () => {
  const parent = modelOrderKey(null, 'W1');
  const local = modelOrderKey('P2', 'W1');
  const child = modelOrderKey('P2', 'W2');
  const childRow = { kind: 'row', project: null, work: 'W2' } as const;
  const views = [saved(childRow, { name: 'Details', description: '', parent: 'W1', deleted: false }),
    saved(parent, { ...emptyModelOrder, prefix: [{ agent: 'claude' }] }), saved(local, { ...emptyModelOrder, prefix: [{ agent: 'codex' }] })];
  const before = { agent: 'codex', effective: { model: 'gpt-6.3-astra' } };
  const after = { agent: 'claude', effective: { model: 'sonnet', effort: 'medium' } };
  const previews = new Map([[modelRuleId(child), before], [modelRuleId(parent), after]]);
  const noEdits = modelTable(views, new Map(), ['P2', null], []);
  expect(modelOrderPreview(noEdits, child, previews, [])).toEqual(before);
  const clear = { ...draftOf(local, views[2]), order: clearedModelOrder };
  const draft = modelTable(views, new Map([[modelRuleId(local), clear]]), ['P2', null], []);
  expect(modelOrderPreview(draft, child, previews, [])).toEqual(after);
});

const row = (work: string, name: string, parent: string | null = null): RowDraft => ({
  key: { kind: 'row', project: null, work }, definition: { name, description: '', parent, deleted: false },
});
const build = row('W1', 'Build');
const review = row('W2', 'Review');
const views = [saved(build.key, build.definition), saved(review.key, review.definition)];
const reasons = new Map<string, string>();
const numbered = (drafts: Drafts, notes = reasons) => renumberNewWork(identifyNewWork(drafts), notes, 'W3').drafts;
const add = (drafts: Drafts, name: string, parent?: string) => {
  const entry = row(nextDraftWork('W3', drafts), name, parent);
  return numbered(new Map(drafts).set(modelRuleId(entry.key), entry));
};
const definitions = (drafts: Drafts) => [...drafts.values()].filter((draft): draft is RowDraft => 'definition' in draft);

test('undoing deletion after a renumber restores the new child and keeps a renamed new parent only once', () => {
  const draft = add(add(new Map(), 'Child', 'W1'), 'Another parent');
  const removal = stageModelRemoval(build.key, views, draft, reasons);
  const current = numbered(removal.applied);
  const other = definitions(current).find(entry => entry.definition.name === 'Another parent')!;
  current.set(modelRuleId(other.key), { ...other, definition: { ...other.definition, name: 'Renamed parent' } });
  const undone = undoStage(removal, current, reasons);
  const changes = [...numbered(undone.drafts).values()].map(entry => serialize(entry, []));
  expect(changes).toHaveLength(2);
  expect(changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ content: expect.objectContaining({ name: 'Renamed parent', parent: null }) }),
    expect.objectContaining({ content: expect.objectContaining({ name: 'Child', parent: 'W1' }) }),
  ]));
  expect(changes.map(edit => edit.key.work).sort()).toEqual(['W3', 'W4']);
});

test('undo leaves subsequent additions, removals, and an independent staged deletion in place', () => {
  let current = add(add(new Map(), 'Child', 'W1'), 'Will be removed');
  const first = stageModelRemoval(build.key, views, current, reasons);
  current = add(numbered(first.applied), 'Added later');
  const abandoned = definitions(current).find(entry => entry.definition.name === 'Will be removed')!;
  current = numbered(stageModelRemoval(abandoned.key, views, current, reasons).applied);
  const second = stageModelRemoval(review.key, views, current, reasons);
  current = numbered(undoStage(first, numbered(second.applied), reasons).drafts);
  expect(definitions(current).map(entry => [entry.definition.name, entry.definition.deleted])).toEqual(expect.arrayContaining([
    ['Added later', false], ['Child', false], ['Review', true],
  ]));
  expect(definitions(current)).toHaveLength(3);
  expect(definitions(numbered(undoStage(second, current, reasons).drafts)).map(entry => entry.definition.name).sort())
    .toEqual(['Added later', 'Child']);
});

test('undoing reset restores the old description and retains subsequent row and model edits', () => {
  const { key } = build;
  const override = modelOrderKey(null, key.work);
  const oldOrder = saved(override, { ...emptyModelOrder, prefix: [{ agent: 'claude', values: { model: 'sonnet' } }] });
  const reset = stageDrafts(new Map(), reasons, new Map(), [
    { ...build, base: views[0], definition: { ...build.definition, description: 'Recommended description' } },
    { ...draftOf(override, oldOrder), fixed: true },
    row('W3', 'Suggested row'),
  ]);
  const current = add(numbered(reset.applied), 'New row');
  const edited = definitions(current).find(entry => entry.key.work === key.work)!;
  current.set(modelRuleId(key), { ...edited, definition: { ...edited.definition, name: 'Renamed' } });
  const suggested = definitions(current).find(entry => entry.definition.name === 'Suggested row')!;
  current.set(modelRuleId(suggested.key), { ...suggested, definition: { ...suggested.definition, name: 'Kept suggestion' } });
  const order = current.get(modelRuleId(override))!;
  if (!('order' in order)) throw new Error('Missing reset order');
  current.set(modelRuleId(override), { ...order, rows: [{ id: 'user', agent: 'claude', values: { model: 'opus' } }] });
  const undone = numbered(undoStage(reset, current, reasons).drafts);
  expect(undone.get(modelRuleId(key))).toMatchObject({ definition: { name: 'Renamed', description: '' } });
  expect(undone.get(modelRuleId(override))).toMatchObject({ fixed: false, rows: [{ values: { model: 'opus' } }] });
  expect(definitions(undone).some(entry => entry.definition.name === 'New row')).toBe(true);
  expect(definitions(undone).some(entry => entry.definition.name === 'Kept suggestion')).toBe(true);
});

test('undoing restoration preserves a later edit to a new row', () => {
  const deleted = saved(review.key, { ...review.definition, deleted: true });
  const restore = restorationDrafts([{ base: deleted, version: { ...deleted.latest!, content: review.definition } }]);
  const current = add(new Map(), 'Before restore');
  const stage = stageDrafts(current, reasons, current, restore);
  const edited = [...numbered(stage.applied).values()].find(entry => 'definition' in entry && entry.localWork) as RowDraft;
  const amended = numbered(new Map(stage.applied).set(modelRuleId(edited.key), {
    ...edited, definition: { ...edited.definition, name: 'After restore' },
  }));
  expect(definitions(numbered(undoStage(stage, amended, reasons).drafts)).map(entry => entry.definition.name)).toEqual(['After restore']);
});

test('the draft previews only effective launch values', () => {
  const agents = readServerAgents(`agents:
  claude:
    params:
      model: [opus, sonnet]
      effort: [low, high]
    without:
      opus: [effort]
`);
  if (!agents.ok) throw new Error('Invalid agent fixture');
  const key = modelOrderKey(null, 'W1');
  const content = { ...emptyModelOrder, prefix: [{ agent: 'claude', values: { model: 'opus', effort: 'high' } }] };
  const draft = draftOf(key, undefined, { content, state: 'normal', expiresAt: null, trial: null });
  const table = modelTable(views, new Map([[modelRuleId(key), draft]]), [null], agents.value.agents);
  expect(modelOrderPreview(table, key, new Map(), agents.value.agents)).toEqual({ agent: 'claude', effective: { model: 'opus' } });
});
