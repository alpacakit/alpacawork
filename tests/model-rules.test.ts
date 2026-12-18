import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { type ModelPickInputs, type ModelRuleEdit, type ModelRuleKey, type ModelWorkKey, type ModelRuleOrder, type ModelRulePolicy, requestModelPickSchema } from '@alpacawork/contract';
import { ControlStore } from '@alpacawork/db';
import { parseAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { ModelRules, modelRootKey } from '@alpacawork/backend/test-dist/control/model-rules.js';
import { appendChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { initializeControlFixture, seedFixtureTask } from './helpers/control-fixture.ts';

const at = '2026-12-20T00:00:00.000Z';
const until = '2026-12-21T09:00:00+09:00';
const ruleKey = (project: string, key: ModelWorkKey) => ({ kind: 'order' as const, project, ...key });
const owner: ModelWorkKey = { role: 'owner', work: '実装', target: null };
const say = { agent: 'claude', values: { model: 'sonnet', effort: 'high' } };
const effort = { agent: 'claude', values: { model: 'opus', effort: 'low' } };
const spare = { agent: 'codex', values: { model: 'gpt-6.2-sol' } };
const configure = (shell = 'agents: {claude: {}, codex: {}, pi: {}}') => parseAgentsSettings(shell);

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-model-rules-'));
  const project = initializeControlFixture(root);
  const store = new ControlStore(root, { busyTimeoutMs: 1_000 });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const model = (now = at, config = configure()) => new ModelRules(store.connection, config, now);
  const add = (changes: ModelRuleEdit[], now = at) => store.write(() => model(now).set(changes));
  return { root, project, store, model, add };
}

const edit = (key: ModelRuleKey, content: ModelRuleOrder | ModelRulePolicy) => ({
  key, content, expectedVersion: 0, expectedActiveVersion: null, reason: 'Set fixture work order',
});

test('a child wildcard hides the parent check, and only approval of every policy source moves the work row before policy', t => {
  const { root, project, model, add, store } = fixture(t);
  const task = seedFixtureTask(root, project, 'Implement the change');
  const folder = 'Quality/Code', target = { kind: 'check' as const, project: 'P1', check: 'K1', folder };
  store.write(db => {
    const parent = db.prepare("SELECT id FROM tasks WHERE external_id='P1'").get()!.id!;
    const id = String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(task.id)!.id);
    const revision = Number(db.prepare(`INSERT INTO check_catalog_events(project_task_id,entry,kind,definition,at,actor)
      VALUES (?,'K1','added',?,?,'{"kind":"human"}')`).run(parent,
        JSON.stringify({ path: folder, text: 'Check the behavior', when: 'When making changes', pass: 'The command works', how: 'self', from: [] }), at).lastInsertRowid);
    appendChecklistEvent(db, id, { kind: 'added', item: 1, at, run: null, because: null,
      detail: { text: 'Check the behavior', pass: 'The command works', how: 'self', path: null,
        source: { kind: 'catalog', check: 'K1', project: 'P1', revision } } });
  });
  assert.throws(() => model().keyFor(task.id, project, 'owner', { check: 'C1' }), /requires --work/);
  assert.throws(() => model().keyFor(task.id, project, 'owner', { work: 'Unknown' }), (error: any) =>
    error.detail.works.length === 6 && error.detail.works.includes('実装'));
  const key = model().keyFor(task.id, project, 'owner', { work: '実装', check: 'C1' });
  assert.deepEqual(key, { ...owner, target });
  const parent = ruleKey('P1', key);
  add([
    edit(modelRootKey('*'), { prefix: [spare, 'stop'], exclude: [], preferTo: [] }),
    edit(ruleKey('P1', owner), { prefix: [effort], exclude: [], preferTo: [] }),
    edit(parent, { prefix: [say], exclude: [], preferTo: ['P1'] }),
  ]);
  const policy = { source: 'P1', project, key, prefix: [effort] };
  const input = (policyCandidates: ModelPickInputs['policyCandidates']) =>
    ({ project, key, input: { policyCandidates } });
  assert.deepEqual(model().select(input([policy])).record.candidates.map(c => c.source), ['preferred_work', 'request_policy', 'root']);
  assert.deepEqual(model().select(input([policy, { ...policy, source: project, prefix: [{ agent: 'pi' }] }]))
    .record.candidates.map(c => c.source), ['request_policy', 'request_policy', 'work', 'root']);
  const folders = add(['Quality', folder].map(folder => edit(
    { ...parent, project, target: { kind: 'folder', folder } }, { prefix: [effort], exclude: [], preferTo: [] },
  ))).rows;
  assert.equal(model().select(input([])).record.workVersion, folders[1]?.activeVersion);
  const replaced = add([edit(ruleKey(project, { ...owner, work: null }), { prefix: [spare], exclude: [], preferTo: [] })]);
  assert.ok(replaced.hidden.some(key => key.kind === 'order' && key.target?.kind === 'check'));
  assert.equal(model().select({ project, key: { ...key, target: { ...target, folder: 'Other' } } }).record.workVersion,
    replaced.rows[0]!.activeVersion);
});

test('exclusions respect provenance, selected values are rechecked, and equivalent launches are merged after the overlay', t => {
  const { project, model, add } = fixture(t);
  const order = ruleKey(project, owner);
  add([
    edit({ kind: 'policy', project }, { works: [], efforts: [{ agent: spare.agent, model: spare.values.model, effort: 'high' }],
      exclude: [{ agent: 'claude', effortBelow: 'medium', allowWork: ['設計'] }] }),
    edit(order, { prefix: [say, say, effort], exclude: [{ agent: 'pi' }], preferTo: [] }),
    edit(modelRootKey('*'), { prefix: [spare, { agent: 'pi' }, 'stop'], exclude: [{ agent: 'codex', modelNot: [spare.values.model] }], preferTo: [] }),
  ]);
  const significant = { project, key: owner };
  const chosen = model().select({ ...significant, selected: { model: 'opus', effort: 'high' } });
  const record = requestModelPickSchema.parse(chosen.record);
  assert.deepEqual(record.candidates.map(row => [row.source, row.rank]), [
    ['selected', 0], ['work', 1], ['root', 0],
  ]);
  assert.equal(record.candidates[2]?.effective.effort, 'high');
  assert.deepEqual(record.excluded.map(row => row.excludedBy.source), ['policy', 'work']);
  assert.throws(() => model().select({ ...significant, selected: { model: 'opus', effort: 'low' } }), /selected launch values are excluded/);
  const named = model().select({ ...significant, prefix: [effort, 'stop'], userNamed: true });
  assert.equal(named.record.candidates[0]?.named, true);
  assert.throws(() => model().select({ project: null, key: { ...owner, work: null },
    selected: { model: 'gpt-6.1-terra' } }), (error: any) => error.detail.excluded.excludedBy.source === 'root');
  assert.throws(() => model().select({ ...significant, prefix: [effort, 'stop'], userNamed: true, input: { exclude: [{ model: 'opus' }] } }),
    /No model candidates remain/);
  const allowed = model().select({ project, key: { ...owner, work: '設計' }, prefix: [effort, 'stop'] });
  assert.equal(allowed.rows[0]?.values.effort, 'low');
  const unavailable = model().select({ ...significant, prefix: [{ agent: 'missing' }, 'stop'], requireCandidate: false });
  assert.deepEqual(unavailable.rows, []);
  assert.equal(unavailable.record.excluded[0]?.excludedBy.source, 'unavailable');
});

test('only exclusions change in a temporary policy, then inherited selection defaults and exclusions follow the active versions', t => {
  const { project, model, add } = fixture(t);
  const parent = { kind: 'policy', project: 'P1' } as const;
  const child = { kind: 'policy', project } as const;
  const defaults = (effort: 'high' | 'medium' | 'low') => [{ agent: spare.agent, model: spare.values.model, effort }];
  const initial = add([
    edit(parent, { works: ['Research'], efforts: defaults('high'), exclude: [{ agent: 'claude' }] }),
    edit(child, { works: ['Report'], efforts: defaults('medium'), exclude: [{ agent: 'pi' }] }),
  ]).rows[1]!;
  const select = (rules: ModelRules, project: string) => rules.select({
    project, key: { ...owner, work: 'Research' }, prefix: [say, { agent: 'pi' }, spare, 'stop'],
  });
  assert.equal(select(model(), 'P1').record.candidates.find(row => row.agent === spare.agent)?.effective.effort, 'high');
  assert.deepEqual(select(model(), project).record.candidates.map(row => [row.agent, row.effective.effort]), [['codex', 'medium']]);
  const temporary = add([{ ...edit(child, { works: ['Changed'], efforts: defaults('low'), exclude: [] }),
    expectedVersion: initial.latestVersion, expectedActiveVersion: initial.activeVersion, until,
  }]).rows[0]!;
  assert.equal(temporary.expiry, 'ending');
  assert.deepEqual(temporary.active?.content, { works: ['Report'], efforts: defaults('medium'), exclude: [] });
  assert.deepEqual(select(model(), project).record.candidates.map(row => row.agent), ['pi', 'codex']);
  const after = select(model('2026-12-21T00:00:00.000Z'), project).record;
  assert.deepEqual(after.candidates.map(row => row.agent), ['codex']);
  assert.ok(after.policyVersions.includes(initial.activeVersion!));
});

test('expiry is evaluated at read time, and a stale effective version rejects the whole batch', t => {
  const { project, model, add, store } = fixture(t);
  const key = ruleKey(project, owner), root = modelRootKey('*');
  const normal = add([edit(key, { prefix: [say], exclude: [], preferTo: ['P1'] })]).rows[0]!;
  const temporary = add([
    { ...edit(key, { prefix: [effort], exclude: [], preferTo: ['P1'] }), expectedVersion: 1,
      expectedActiveVersion: normal.activeVersion, until },
    { ...edit(root, { prefix: [spare, 'stop'], exclude: [], preferTo: [] }), until },
  ]).rows;
  assert.equal(temporary[0]?.latest?.changeId, temporary[1]?.latest?.changeId);
  assert.equal(model('2026-12-20T23:59:59.999Z').view(key).activeVersion, temporary[0]?.activeVersion);
  const expiredAt = '2026-12-21T00:00:00.000Z', expired = model(expiredAt);
  assert.equal(expired.view(key).activeVersion, normal.activeVersion);
  assert.equal(expired.view(key).latestVersion, 2);
  assert.equal(expired.view(root).activeVersion, null);
  assert.equal(expired.view(root).expiry, 'expired');
  const update = { ...edit(key, { prefix: [spare], exclude: [], preferTo: [] }), expectedVersion: 2 };
  assert.throws(() => add([edit({ kind: 'policy', project }, { works: ['検証'], efforts: [], exclude: [] }),
    { ...update, expectedActiveVersion: temporary[0]!.activeVersion }], expiredAt), /changed; reload/);
  assert.equal(expired.view({ kind: 'policy', project }).latestVersion, 0);
  // A prior version can be restored even after its profile is removed, and temporary preference is deliberately cleared.
  const restored = store.write(() => model(expiredAt, configure('agents: {pi: {}}')).restore({
    key, expectedVersion: 2, expectedActiveVersion: normal.activeVersion, to: 2, reason: 'Restore the prior order',
  })).rows[0]!;
  assert.equal(restored.active?.state, 'normal');
  assert.deepEqual(restored.active?.content, { prefix: [effort], exclude: [], preferTo: [] });
  assert.equal(restored.unavailable[0]?.agent, 'claude');
  assert.throws(() => store.connection.exec('UPDATE model_rule_versions SET reason=reason'), /immutable/);
});
