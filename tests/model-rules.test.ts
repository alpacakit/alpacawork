import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { type ModelRuleEdit, type ModelRuleKey, type ModelWorkKey, type ModelRuleOrder, type ModelRuleRow, modelOrderKey, modelRulesReadResultSchema, modelRulesResultSchema, requestModelPickSchema } from '@alpacawork/contract';
import { ControlStore } from '@alpacawork/db';
import { parseAgentsSettings, readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { defaultCoordinatorAiStack, ModelRules, modelRootKey } from '@alpacawork/backend/test-dist/control/model-rules.js';
import { appendChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { assignResponsible, currentTaskHash, initializeControlFixture, seedFixtureTask } from './helpers/control-fixture.ts';
import { call, callerWorkspace } from './coordinator-caller.fixture.ts';

const at = '2026-12-20T00:00:00.000Z';
const until = '2026-12-21T09:00:00+09:00';
const ruleKey = (project: string | null, key: ModelWorkKey) => ({ kind: 'order' as const, project, ...key });
const workKey: ModelWorkKey = { coordinator: false, work: 'W11', target: null };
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
  add([edit({ kind: 'row', project: null, work: 'W11' }, definition('Build'))]);
  return { root, project, store, model, add };
}

const definition = (name: string, parent: string | null = null) => ({ name, parent, description: '', deleted: false });
const edit = (key: ModelRuleKey, content: ModelRuleOrder | ModelRuleRow) => ({
  key, content, expectedVersion: 0, expectedActiveVersion: null, reason: 'Set fixture work order',
});

function addCatalogItem(db: DatabaseSync, task: string, folder: string) {
  const parent = db.prepare("SELECT id FROM tasks WHERE external_id='P1'").get()!.id!;
  const id = String(db.prepare('SELECT id FROM tasks WHERE external_id=?').get(task)!.id);
  const revision = Number(db.prepare(`INSERT INTO check_catalog_events(project_task_id,entry,kind,definition,at,actor)
    VALUES (?,'K1','added',?,?,'{"kind":"human"}')`).run(parent,
      JSON.stringify({ path: folder, text: 'Check the behavior', when: 'When making changes', pass: 'The command works', how: 'self', from: [] }), at).lastInsertRowid);
  appendChecklistEvent(db, id, { kind: 'added', item: 1, at, run: null, because: null,
    detail: { text: 'Check the behavior', pass: 'The command works', how: 'self', path: null,
      source: { kind: 'catalog', check: 'K1', project: 'P1', revision } } });
}

test('model versions and their reasons commit together, with no duplicate effects or reasons in receipts', t => {
  const { store, model, project } = fixture(t);
  const rules = model();
  const db = store.connection;
  const keys = [modelRootKey(), ruleKey(project, workKey)];
  const changes = keys.map(key => ({ ...edit(key, { prefix: [say], exclude: [], preferTo: [] }), reason: undefined }));
  const save = (rows: ModelRuleEdit[], reason?: string) => store.write(() => rules.set(rows, { actor: 'human', reason }));
  const effects = () => db.prepare(`SELECT h.before_model_version_id AS previous, h.after_model_version_id AS id,
    v.reason, r.id AS reasonId, r.operation_id AS operation, r.body FROM change_history h
    JOIN change_reasons r ON r.id=h.reason_id JOIN model_rule_versions v ON v.id=h.after_model_version_id WHERE v.kind='order' ORDER BY h.seq`).all();
  const body = 'Private update rationale';
  assert.throws(() => save(changes), { code: 'invalid_input' });
  assert.throws(() => save(changes, '  '), { code: 'invalid_input' });
  assert.throws(() => save([{ ...changes[0]!, reason: body }], body), { code: 'invalid_input' });
  const receipt = save(changes, '  ' + body + '  ');
  assert.deepEqual(effects().map(row => row.id), receipt.rows.map(row => row.activeVersion));
  assert.equal(effects()[0]!.reasonId, effects()[1]!.reasonId);
  assert.ok(effects().every(row => row.reason === null && row.body === body));
  assert.deepEqual(rules.list({ text: body }, () => true).rows, []);
  assert.doesNotMatch(JSON.stringify(receipt), /Private update rationale|content/);
  assert.throws(() => save(changes, body), (error: any) => {
    assert.equal(error.code, 'conflict');
    assert.deepEqual(error.detail, receipt.rows[0]);
    return true;
  });
  const oldRows = receipt.rows.map(row => ({ ...row, latest: { reason: body }, active: { reason: body } }));
  assert.deepEqual(modelRulesResultSchema.parse({ ...receipt, rows: oldRows }), receipt);
  const read = (key: ModelRuleKey) => rules.get(key, undefined, undefined, true, rule => rule.project === null).history!;
  assert.deepEqual(read(keys[0]!)[0]!.reason, { status: 'restricted' });
  const initial = read({ kind: 'row', project: null, work: 'W1' })[0]!
  assert.equal(initial.reason.status, 'recorded');
  assert.deepEqual(rules.list({ text: 'Initialize work rows' }, () => true).rows, []);
  const next = changes.map(change => ({ ...change, ...revision(rules, change.key), reason: body }));
  assert.deepEqual(save(next).rows, []);
  assert.equal(db.prepare('SELECT count(*) AS n FROM change_reasons').get()!.n, 2);
  const updates = next.map(change => ({ ...change, content: { ...change.content, prefix: [spare] } }));
  db.exec(`CREATE TEMP TRIGGER refuse_second BEFORE INSERT ON change_history WHEN NEW.project IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'reject second effect'); END`);
  assert.throws(() => save(updates), /reject second effect/);
  db.exec('DROP TRIGGER refuse_second');
  assert.equal(effects().length, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM change_operations').get()!.n, 2);
  save(updates);
  const [, , first, second] = effects();
  assert.equal(first!.operation, second!.operation);
  assert.notEqual(first!.reasonId, second!.reasonId);
  assert.equal(first!.previous, receipt.rows[0]!.activeVersion);
  assert.deepEqual(read(keys[0]!)[0]!.reason, { status: 'recorded', source: 'user', text: body });
});

test('an invalid project order rolls back the global edit in the same save', t => {
  const { project, model, add } = fixture(t);
  const root = modelRootKey();
  assert.throws(() => add([
    edit(root, { prefix: [say], exclude: [], preferTo: [] }),
    edit(ruleKey(project, workKey), { prefix: [], exclude: [], preferTo: [] }),
  ]), /needs a candidate or a stop/);
  assert.equal(model().view(root).latestVersion, 0);
});

function revision(rules: ModelRules, key: ModelRuleKey) {
  const { latestVersion: expectedVersion, activeVersion: expectedActiveVersion } = rules.view(key);
  return { key, expectedVersion, expectedActiveVersion, reason: 'Update model settings' };
}

test('a coordinator restore checks the final default order in either batch order and rolls back all versions', t => {
  for (const reverse of [false, true]) {
    const { model, add } = fixture(t);
    const rules = model();
    const root = modelRootKey(), coordinator = modelRootKey(true);
    const order = (prefix: ModelRuleOrder['prefix']) => ({ prefix, exclude: [], preferTo: [] });
    const first = add([edit(coordinator, order([]))]).rows[0]!;
    const batch = (prefix: ModelRuleOrder['prefix']) => {
      const changes = [{ ...revision(rules, coordinator), to: first.latestVersion }, { ...revision(rules, root), content: order(prefix) }];
      return add(reverse ? changes.reverse() : changes);
    };
    const before = [root, coordinator].map(key => revision(rules, key));
    assert.throws(() => batch(['stop']), /no eligible launch candidates/);
    assert.deepEqual([root, coordinator].map(key => revision(rules, key)), before);
    add([{ ...revision(rules, coordinator), content: order([say]) }, { ...revision(rules, root), content: order(['stop']) }]);
    batch([spare, 'stop']);
    assert.equal(defaultCoordinatorAiStack(rules.db, configure())[0]?.values.model, spare.values.model);
  }
});

test('coordinator falls back to the configured default order before automatic completion', t => {
  const { model, add } = fixture(t);
  add([edit(modelRootKey(), { prefix: [spare, 'stop'], exclude: [], preferTo: [] }),
    edit(modelRootKey(true), { prefix: [say], exclude: [], preferTo: [] })]);
  modelRulesReadResultSchema.parse(model().list({ project: 'P1', editor: 'settings' }, () => true));
  assert.deepEqual(model().select({ project: null, key: { coordinator: true, work: null, target: null } }).rows.map(row => row.agent),
    ['claude', 'codex']);
});

test('a project Run can read the ancestor rule version listed by the CLI and is denied sibling rules', async t => {
  const w = callerWorkspace(t);
  const other = (await new ControlTaskCommands(w.root, { kind: 'human' }).create({
    kind: 'project', color: '#39659b', parentId: 'P1', userRequested: null, tasks: [{ title: 'Other project' }],
  })).tasks[0]!.id;
  const task = seedFixtureTask(w.root, w.project, 'List model rules');
  const placement = await assignResponsible(w.root, task, 'codex');
  const held = w.heldRun({ task: task.id, placementId: placement.id });
  const parent = ruleKey('P1', { ...workKey, work: 'W3' });
  const sibling = { ...parent, project: other };
  const url = await w.start();
  const batch = [parent, sibling].map(key => ({
    ...edit(key, { prefix: [spare], preferTo: [], exclude: [] }), reason: undefined,
  }));
  const receipt = await call(url, ['model', 'rules', 'set', '--changes', JSON.stringify(batch), '--reason', 'Shared private reason']);
  assert.equal(receipt.rows.length, 2);
  assert.doesNotMatch(JSON.stringify(receipt), /Shared private reason|content/);
  const run = (verb: string, ...args: string[]) => call(url, ['model', 'rules', verb, ...args], held.env);
  const listed = await run('list', '--project', parent.project, '--text', 'Codex');
  assert.doesNotMatch(JSON.stringify(listed), /Shared private reason/);
  const listedParent = listed.rows.find((row: { key: ModelRuleKey }) => row.key.project === parent.project);
  assert.deepEqual(listedParent?.key, parent);
  const readVersion = await run('get', '--key', JSON.stringify(listedParent.key), '--version', '1');
  assert.equal(readVersion.version.id, listedParent.activeVersion);
  assert.deepEqual(readVersion.version.reason, { status: 'restricted' });
  const root = (await run('get', '--root')).rows[0];
  assert.deepEqual(root.key, modelRootKey());
  assert.equal(root.activeVersion, null);
  assert.ok(root.availability.first);
  const preview = await run('preview', '--task', task.id, '--work', parent.work!);
  assert.equal(preview.workVersion, listedParent.activeVersion);
  assert.match(preview.summary, /\[work\]/);
  assert.equal(preview.candidates[0].effective.model, spare.values.model);
  await assert.rejects(run('list', '--project', other), { code: 'forbidden' });
  await assert.rejects(run('get', '--key', JSON.stringify(sibling), '--version', '1'), { code: 'forbidden' });
  await assert.rejects(run('preview', '--project', other), { code: 'forbidden' });
});

test('coordinator selection applies exclusions from its own root order', t => {
  const { add, model } = fixture(t);
  const root = add([edit(modelRootKey(true), {
    prefix: [say, spare, 'stop'], exclude: [{ agent: 'claude' }], preferTo: [],
  })]).rows[0]!;
  const { rows, record } = model().select({ project: null, key: { coordinator: true, work: null, target: null } });
  assert.deepEqual(rows.map(row => row.agent), ['codex']);
  assert.equal(record.excluded[0]?.excludedBy.version, root.activeVersion);
});

test('a project Run previews the same workspace order the coordinator uses', async t => {
  const w = callerWorkspace(t);
  const task = seedFixtureTask(w.root, w.project, 'Preview the workspace coordinator');
  const placement = await assignResponsible(w.root, task, 'codex');
  const held = w.heldRun({ task: task.id, placementId: placement.id });
  const settings = readAgentsSettings(w.root);
  assert.ok(settings.ok);
  const coordinator = { ...spare, values: { ...spare.values, effort: 'high' } };
  const key = { coordinator: true, work: null, target: null } as const;
  const store = new ControlStore(w.root);
  let runtime: ReturnType<typeof defaultCoordinatorAiStack>;
  try {
    store.write(db => new ModelRules(db, settings.config).set([
      edit({ kind: 'order', project: w.project, coordinator: false, work: null, target: null },
        { prefix: [say, 'stop'], exclude: [], preferTo: [] }),
      edit(modelRootKey(true), { prefix: [coordinator, 'stop'], exclude: [], preferTo: [] }),
    ]));
    runtime = defaultCoordinatorAiStack(store.connection, settings.config);
    assert.equal(runtime[0]?.agent, 'codex');
    assert.deepEqual(new ModelRules(store.connection, settings.config).select({ project: w.project, key }).rows, runtime);
  } finally { store.close(); }
  const url = await w.start();
  const preview = (...args: string[]) => call(url, ['model', 'rules', 'preview', '--role', 'coordinator', ...args], held.env);
  const result = await preview();
  assert.deepEqual(result.key, key);
  assert.equal(result.project, null);
  assert.equal(result.workVersion, null);
  assert.deepEqual(result.candidates.map(({ agent, effective }: { agent: string; effective: Record<string, unknown> }) =>
    [agent, effective.model, effective.effort]), runtime.map(({ agent, values }) => [agent, values.model, values.effort]));
  for (const [option, value] of [['--task', task.id], ['--project', w.project], ['--work', 'Research'], ['--item', 'C1']] as const)
    await assert.rejects(preview(option, value), { code: 'invalid_input' });
});

test('replacing a temporary root through a permanent prefix edit keeps the normal exclusions', t => {
  const { add, model } = fixture(t);
  const key = modelRootKey();
  const normal = add([edit(key, { prefix: [say, spare], exclude: [{ agent: 'pi' }], preferTo: [] })]).rows[0]!;
  const temporary = add([{ ...edit(key, { prefix: [say, spare], exclude: [{ agent: 'claude' }], preferTo: [] }),
    expectedVersion: normal.latestVersion, expectedActiveVersion: normal.activeVersion, until }]).rows[0]!;
  const replaced = add([{ key, prefix: [spare, say, 'stop'], reason: 'Replace the root order',
    expectedVersion: temporary.latestVersion, expectedActiveVersion: temporary.activeVersion, replaceTemporary: true }]).rows[0]!;
  assert.equal(model().view(replaced.key).active?.state, 'normal');
  assert.deepEqual(model().view(replaced.key).active?.content, { prefix: [spare, say, 'stop'], exclude: [{ agent: 'pi' }], preferTo: [] });
});

test('trial versions require a work row, a normal fallback, and a valid reviewer', t => {
  const { project, add, model } = fixture(t);
  const key = ruleKey(project, workKey);
  const base = edit(key, { prefix: [say], exclude: [], preferTo: [] });
  const trial = { ...base, until, trial: { reviewer: spare } };
  assert.throws(() => add([trial]), /existing normal version/);
  const normal = add([base]).rows[0]!;
  for (const wrongKey of [{ ...key, project: null }, { ...key, work: null }, modelRootKey()]) {
    const other = add([{ ...base, key: wrongKey }]).rows[0]!;
    assert.throws(() => add([{ ...trial, key: wrongKey, expectedVersion: 1, expectedActiveVersion: other.activeVersion }]),
      /project work row/);
  }
  const change = { ...trial, expectedVersion: 1, expectedActiveVersion: normal.activeVersion };
  assert.throws(() => add([{ ...change, trial: { reviewer: { agent: 'codex', values: { model: 'missing' } } } }]),
    /trial reviewer is unavailable/);
  const started = add([change]).rows[0]!;
  assert.equal(model().view(started.key).active?.state, 'trial');
  assert.equal(model().view(started.key).active?.returnVersion, normal.latestVersion);
  assert.equal(model('2026-12-21T00:00:00.000Z').view(key).activeVersion, normal.activeVersion);
});

test('a work row without a model uses the workspace root to validate and resolve launch values', t => {
  const { project, add, model } = fixture(t);
  const settings = configure('agents: {claude: {params: {model: [sonnet, opus], effort: [high, low]}}}');
  const key = ruleKey(project, workKey);
  add([
    edit(modelRootKey(), { prefix: [effort], exclude: [], preferTo: [] }),
    edit(key, { prefix: [{ agent: 'claude' }, 'stop'], exclude: [], preferTo: [] }),
  ]);
  const rules = model(at, settings);
  const listed = rules.list({}, () => true).rows;
  assert.deepEqual(listed.find(row => row.key.project === project && row.key.kind === 'order')?.unavailable, []);
  assert.equal(listed.filter(row => row.key.kind === 'order' && row.key.project === null).length, 1);
  assert.deepEqual(rules.select({ project, key: workKey }).rows, [effort]);
});

test('exclusions respect provenance, selected values are rechecked, and equivalent launches are merged after the overlay', t => {
  const { project, model, add } = fixture(t);
  const order = ruleKey(project, workKey);
  add([
    edit(order, { prefix: [say, say, effort],
      exclude: [{ agent: 'pi' }, { agent: 'claude', effortBelow: 'medium' }], preferTo: [] }),
    edit(modelRootKey(), { prefix: [spare, { agent: 'pi' }, 'stop'], exclude: [{ agent: 'codex', modelNot: [spare.values.model] }], preferTo: [] }),
  ]);
  const significant = { project, key: workKey };
  const chosen = model().select({ ...significant, selected: { model: 'opus', effort: 'high' } });
  const record = requestModelPickSchema.parse(chosen.record);
  assert.deepEqual(record.candidates.map(row => [row.source, row.rank]), [
    ['selected', 0], ['work', 1], ['root', 0],
  ]);
  assert.deepEqual(record.excluded.map(row => row.excludedBy.source), ['work', 'work']);
  assert.throws(() => model().select({ ...significant, selected: { model: 'opus', effort: 'low' } }), /selected launch values are excluded/);
  const named = model().select({ ...significant, prefix: [effort, 'stop'], userNamed: true });
  assert.equal(named.record.candidates[0]?.named, true);
  const explicit = model().select({ ...significant, prefix: [effort, spare, 'stop'],
    selected: { effort: 'high' }, input: { exclude: [{ effortBelow: 'medium' }] } });
  assert.equal(explicit.record.candidates[0]?.source, 'selected');
  assert.equal(explicit.rows[0]?.values.effort, 'high');
  assert.throws(() => model().select({ project: null, key: { ...workKey, work: null },
    selected: { model: 'gpt-6.1-terra' } }), (error: any) => error.detail.excluded.excludedBy.source === 'root');
  assert.throws(() => model().select({ ...significant, prefix: [effort, 'stop'], userNamed: true, input: { exclude: [{ model: 'opus' }] } }),
    /No model candidates remain/);
  const allowed = model().select({ project, key: { ...workKey, work: 'W2' }, prefix: [effort, 'stop'] });
  assert.equal(allowed.rows[0]?.values.effort, 'low');
  const unavailable = model().select({ ...significant, prefix: [{ agent: 'missing' }, 'stop'], requireCandidate: false });
  assert.deepEqual(unavailable.rows, []);
  assert.equal(unavailable.record.excluded[0]?.excludedBy.source, 'unavailable');
});

test('expiry is evaluated at read time, and a stale effective version rejects the whole batch', t => {
  const { project, model, add, store } = fixture(t);
  const key = ruleKey(project, workKey), root = modelRootKey();
  const normal = add([edit(key, { prefix: [say], exclude: [], preferTo: ['P1'] })]).rows[0]!;
  const temporary = add([
    { ...edit(key, { prefix: [effort], exclude: [], preferTo: ['P1'] }), expectedVersion: 1,
      expectedActiveVersion: normal.activeVersion, until },
    { ...edit(root, { prefix: [spare, 'stop'], exclude: [], preferTo: [] }), until },
  ]).rows;
  assert.equal(model().view(key).latest?.changeId, model().view(root).latest?.changeId);
  assert.equal(model('2026-12-20T23:59:59.999Z').view(key).activeVersion, temporary[0]?.activeVersion);
  const expiredAt = '2026-12-21T00:00:00.000Z', expired = model(expiredAt);
  assert.equal(expired.view(key).activeVersion, normal.activeVersion);
  assert.equal(expired.view(key).latestVersion, 2);
  assert.equal(expired.view(root).activeVersion, null);
  assert.equal(expired.view(root).expiry, 'expired');
  const update = { ...edit(key, { prefix: [spare], exclude: [], preferTo: [] }), expectedVersion: 2 };
  assert.throws(() => add([edit({ kind: 'row', project, work: 'W12' }, definition('Verify')),
    { ...update, expectedActiveVersion: temporary[0]!.activeVersion }], expiredAt), /changed; reload/);
  assert.equal(expired.view({ kind: 'row', project, work: 'W12' }).latestVersion, 0);
  const restored = store.write(() => expired.restore({
    key, expectedVersion: 2, expectedActiveVersion: normal.activeVersion, to: 2, reason: 'Restore the prior order',
  })).rows[0]!;
  assert.equal(expired.view(restored.key).active?.state, 'normal');
  assert.deepEqual(expired.view(restored.key).active?.content, { prefix: [effort], exclude: [], preferTo: [] });
  assert.throws(() => store.connection.exec('UPDATE model_rule_versions SET reason=reason'), /immutable/);
});

test('named invalid models and profiles report the configured choices without falling back', t => {
  const { model } = fixture(t);
  const rules = model();
  const input = { project: null, key: { ...workKey, work: null } };
  assert.throws(() => rules.select({ ...input, userNamed: true, prefix: [{ agent: 'claude', values: { model: 'missing' } }] }),
    (error: any) => error.code === 'invalid_input' && error.detail.key === 'model' && error.detail.candidates.includes('opus'));
  assert.throws(() => rules.select({ ...input, placement: { prefix: null, profile: 'missing', userNamed: true, input: {} } }),
    (error: any) => error.code === 'invalid_input' && error.detail.agents.includes('claude'));
});

test('a history read checks the requested version, and a failed restore leaves the active order unchanged', t => {
  const { root, project, model, add, store } = fixture(t);
  const key = ruleKey(project, workKey);
  const first = add([edit(key, { prefix: [say, 'stop'], exclude: [], preferTo: [] })]).rows[0]!;
  const second = add([{ ...edit(key, { prefix: [spare, 'stop'], exclude: [], preferTo: [] }),
    expectedVersion: 1, expectedActiveVersion: first.activeVersion }]).rows[0]!;
  const removedModel = model(at, configure('agents: {claude: {params: {model: [opus]}}, codex: {}}'));
  assert.deepEqual(removedModel.get(key).rows[0]?.unavailable, []);
  const earlier = removedModel.get(key, 1);
  assert.equal(earlier.version?.id, first.activeVersion);
  assert.equal(earlier.rows[0]?.activeVersion, second.activeVersion);
  assert.equal(earlier.rows[0]?.unavailable[0]?.agent, 'claude');
  assert.equal(earlier.rows[0]?.availability?.first, null);
  const restore = { key, expectedVersion: 2, expectedActiveVersion: second.activeVersion, to: 1, reason: 'Restore work order' };
  assert.throws(() => store.write(() => removedModel.restore(restore)), /unavailable launch candidates/);
  const missingCommand = model(at, configure(JSON.stringify({ agents: { claude: { command: join(root, 'missing') }, codex: {} } })));
  assert.equal(missingCommand.get(key, 1).rows[0]?.availability?.candidates[0]?.status, 'unavailable');
  assert.throws(() => store.write(() => missingCommand.restore(restore)), /no eligible launch candidates/);
  const disabled = model(at, configure('agents: {claude: {enabled: false}, codex: {}}'));
  assert.throws(() => store.write(() => disabled.restore(restore)), /no eligible launch candidates/);
  assert.equal(disabled.view(key).activeVersion, second.activeVersion);

  const mixed = add([{ ...edit(key, { prefix: [say, spare, 'stop'], exclude: [], preferTo: [] }),
    expectedVersion: 2, expectedActiveVersion: second.activeVersion }]).rows[0]!;
  store.write(() => disabled.restore({ ...restore, expectedVersion: 3, expectedActiveVersion: mixed.activeVersion, to: 3 }));
  assert.equal(disabled.view(key).unavailable[0]?.agent, 'claude');
  assert.equal(disabled.select({ project, key: workKey }).rows[0]?.agent, 'codex');
});

test('work selection reaches the workspace order when no row matches or all its choices are excluded, up to stop', t => {
  const { project, model, add } = fixture(t);
  const key = ruleKey(project, workKey);
  const rules = model();
  const select = () => rules.select({ project, key: workKey, requireCandidate: false });
  add([edit(modelRootKey(), { prefix: [spare, 'stop'], exclude: [], preferTo: [] })]);
  assert.deepEqual(select().record.candidates.map(row => row.source), ['root']);
  assert.match(select().summary, /\[root\].*no matching work row/);

  const content = { prefix: [say, effort], exclude: [{ agent: 'claude' }], preferTo: [] };
  const doomed = add([edit(key, content)]).rows[0]!;
  assert.deepEqual(select().rows.map(row => row.agent), ['codex']);
  assert.match(select().summary, /no eligible work candidate/);
  add([{ ...edit(key, { ...content, prefix: [...content.prefix, 'stop'] }),
    expectedVersion: 1, expectedActiveVersion: doomed.activeVersion }]);
  assert.deepEqual(select().rows, []);
});


test('explicit orders, policy, check, folders, row, parent, and default share one candidate sequence', t => {
  const { root, project, model, store, add } = fixture(t);
  const task = seedFixtureTask(root, project, 'Build and verify');
  store.write(db => addCatalogItem(db, task.id, 'Quality/Code'));
  add([edit({ kind: 'row', project: null, work: 'W12' }, definition('Detail', 'W11'))]);
  const rules = model();
  const key = rules.keyFor(task.id, project, { work: 'Build/Detail', item: 'C1' });
  const specific = ruleKey(null, key);
  const local = ruleKey(project, { ...key, target: null });
  const target = { kind: 'folder' as const, folder: 'Quality/Code' };
  const check = { ...specific, project: 'P1' };
  const parent = ruleKey(project, workKey);
  const defaultKey = modelOrderKey(project);
  const order = (prefix: ModelRuleOrder['prefix'], exclude: ModelRuleOrder['exclude'] = [], preferTo: string[] = []) =>
    ({ prefix, exclude, preferTo });
  const ai = (model: string, effort = 'high') => ({ agent: 'claude', values: { model, effort } });
  const versions = add([
    edit(check, order([ai('sonnet', 'low')], [{ agent: 'pi' }])),
    edit({ ...specific, target }, order([ai('sonnet', 'medium')])),
    edit({ ...local, target: { kind: 'folder', folder: 'Quality' } }, order([say])),
    edit(local, order([ai('opus', 'medium')])),
    edit(parent, order([{ ...spare, values: { ...spare.values, effort: 'high' } }])),
    edit(defaultKey, order([spare], [{ agent: 'codex' }])),
  ]).rows;
  const policy = { source: 'P1', project, key, prefix: [ai('haiku')] };
  const solve = () => rules.select({ project, key, input: { policyCandidates: [policy] }, prefix: [ai('opus')],
    placement: { profile: null, prefix: [ai('haiku', 'low')], userNamed: true, input: {} },
    selected: { effort: 'low' } }).record;
  const regular = solve();
  assert.deepEqual(regular.candidates.slice(0, 8).map(candidate => [candidate.source, candidate.version]), [
    ['selected', null], ['placement', null], ['request_policy', null],
    ...versions.slice(0, 5).map(version => ['work', version.activeVersion]),
  ]);
  assert.ok(regular.excluded.some(row => row.source === 'root' && row.excludedBy.source === 'root'));
  assert.ok(regular.excluded.some(row => row.source === 'completion' && row.agent === 'pi' && row.excludedBy.source === 'work'));
  add([{ ...revision(rules, local), content: order([ai('opus', 'medium')], [], ['P1']) }]);
  assert.deepEqual(solve().candidates.slice(2, 7).map(row => row.source),
    ['preferred_work', 'preferred_work', 'preferred_work', 'preferred_work', 'request_policy']);
  add([{ ...revision(rules, check), content: order([ai('sonnet', 'low'), 'stop']) }]);
  assert.deepEqual(solve().candidates.map(row => row.source), ['selected', 'placement', 'preferred_work']);
  assert.equal(rules.select({ project, key: { coordinator: false, work: null, target: null } }).record.rootVersion, versions[5]?.activeVersion);
});

test('row names release on delete and restoration validates parent and live references', t => {
  const { model, add, project, store } = fixture(t);
  const rules = model();
  const row = { kind: 'row', project: null, work: 'W11' } as const;
  const child = { ...row, work: 'W12' };
  add([edit(child, definition('Detail', 'W11'))]);
  const remove = (work: string, expectedVersion: number) =>
    store.write(() => rules.delete({ work, expectedVersion, reason: 'Retire fixture row' }));
  assert.throws(() => remove('W11', 1), (error: any) => error.detail.children[0].work === 'W12');
  remove('Build/Detail', 1);
  const override = modelOrderKey(project, 'W11');
  add([edit(override, { prefix: [say], exclude: [], preferTo: [] })]);
  assert.throws(() => remove('W11', 1), (error: any) => error.detail.overrides[0].work === 'W11');
  add([{ ...revision(rules, override), content: { prefix: [], exclude: [], preferTo: [], cleared: true } }]);
  remove('W11', 1);
  const restore = (work: string) => store.write(() => rules.restore({ work, to: 1, expectedVersion: 2, reason: 'Restore fixture row' }));
  assert.throws(() => restore('W12'), (error: any) => error.detail.work === 'W11');
  add([edit({ ...row, project, work: 'W13' }, definition('Build'))]);
  assert.throws(() => restore('W11'), (error: any) => error.detail.kind === 'duplicate_work_name');
  store.write(() => rules.delete({ work: 'W13', project, expectedVersion: 1, reason: 'Release duplicate name' }));
  restore('W11');
  restore('W12');
  assert.equal(rules.keyFor(undefined, project, { work: 'Build/Detail' }).work, 'W12');
});

test('the CLI creates a work row and order together, renames the row, and restores both kinds of version', async t => {
  const w = callerWorkspace(t);
  const task = seedFixtureTask(w.root, w.project, 'Build the feature');
  const store = new ControlStore(w.root);
  try { store.write(db => addCatalogItem(db, task.id, 'Quality/Code')); }
  finally { store.close(); }
  const url = await w.start();
  const cli = (verb: string, ...args: string[]) => call(url, ['model', 'rules', verb, ...args]);
  const flags = ['--project', w.project];
  const save = (version: number) => ['--expected-version', String(version), '--reason', 'Use the agreed model order'];
  const creation = await cli('set', ...flags, '--work', '実行する/Build', '--description', 'Build the feature',
    '--ai-stack', JSON.stringify([spare]), ...save(0));
  const id = creation.rows.find((row: any) => row.key.kind === 'row').key.work;
  assert.equal(creation.rows.length, 2);
  await cli('set', ...flags, '--work', '実行する/Build', '--rename', 'Implement', ...save(1));
  const withWork = [...flags, '--work', id];
  const one = await cli('get', ...withWork, '--history', 'all');
  assert.equal(one.definition.active.content.name, 'Implement');
  assert.equal(one.definitionHistory.length, 2);
  assert.equal(one.history.length, 1);
  assert.deepEqual(one.history[0].content.prefix, [spare]);
  await cli('set', ...withWork, '--exclude', '[{"agent":"claude"}]', ...save(1));
  await cli('restore', ...withWork, '--to', '1', ...save(2));
  assert.deepEqual((await cli('get', ...withWork)).rows[0].active.content.exclude, []);
  const item = ['--task', task.id, '--work', '実行する/Implement', '--item', 'C1'];
  const preview = await cli('preview', ...item);
  assert.equal(preview.key.work, id);
  assert.equal(preview.key.target.check, 'K1');
  assert.equal(preview.availability.first.agent, spare.agent);
  assert.equal((await cli('get', ...withWork, '--check', 'K1')).rows[0].key.target.check, 'K1');
  assert.ok((await cli('list', ...flags, '--text', 'Implement')).rows.some((row: any) => row.key.work === id));
  await cli('delete', ...withWork, ...save(2));
  assert.equal((await cli('list', ...flags, '--deleted')).rows[0].key.work, id);
  await assert.rejects(cli('preview', ...item), { code: 'invalid_input' });
  await cli('restore', ...withWork, '--to', '2', ...save(3));
  const { agent: { placement } } = await call(url,
    ['agent', 'assign', ...item, '--role', 'responsible', '--expected-task-hash', currentTaskHash(w.root, task.id)]);
  await assert.rejects(cli('delete', ...withWork, ...save(4)), (error: any) => error.detail.placements[0].id === placement.id);
  const request = await call(url, ['task', 'request', '--task', task.id,
    '--expected-task-hash', currentTaskHash(w.root, task.id), '--expected-placement-revision', String(placement.revision),
    '--instruction-file', '-'], {}, 'Build the feature');
  assert.ok(request.outcome.request.runId);
  const receiptStore = new ControlStore(w.root, { busyTimeoutMs: 1000 }, true);
  try {
    const receipt = receiptStore.connection.prepare('SELECT model_pick FROM requests WHERE id=?').get(request.outcome.request.requestId);
    assert.deepEqual(requestModelPickSchema.parse(JSON.parse(String(receipt?.model_pick))).key, preview.key);
  } finally { receiptStore.close(); }
  assert.equal((await cli('get', '--root', '--role', 'coordinator')).rows[0].key.coordinator, true);
  assert.equal((await cli('preview')).key.work, null);
});
