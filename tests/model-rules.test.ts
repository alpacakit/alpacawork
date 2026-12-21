import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { type ModelPickInputs, type ModelRuleEdit, type ModelRuleKey, type ModelWorkKey, type ModelRuleOrder, type ModelRulePolicy, modelRulesReadResultSchema, modelRulesResultSchema, requestModelPickSchema } from '@alpacawork/contract';
import { ControlStore } from '@alpacawork/db';
import { parseAgentsSettings, readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { defaultCoordinatorAiStack, ModelRules, modelRootKey } from '@alpacawork/backend/test-dist/control/model-rules.js';
import { appendChecklistEvent } from '@alpacawork/backend/test-dist/control/checklist-events.js';
import { ControlTaskCommands } from '@alpacawork/backend/test-dist/control/task-commands.js';
import { assignResponsible, currentTaskHash, initializeControlFixture, seedFixtureTask } from './helpers/control-fixture.ts';
import { call, callerWorkspace } from './coordinator-caller.fixture.ts';

const at = '2026-12-20T00:00:00.000Z';
const until = '2026-12-21T09:00:00+09:00';
const ruleKey = (project: string, key: ModelWorkKey) => ({ kind: 'order' as const, project, ...key });
const owner: ModelWorkKey = { role: 'owner', work: '実装', target: null };
const say = { agent: 'claude', values: { model: 'sonnet', effort: 'high' } };
const effort = { agent: 'claude', values: { model: 'opus', effort: 'low' } };
const spare = { agent: 'codex', values: { model: 'gpt-6.2-sol' } };
const configure = (shell = 'agents: {claude: {}, codex: {}, pi: {}}') => parseAgentsSettings(shell);
const humanWrite = { actor: 'human', caller: { kind: 'human' } } as const;

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-model-rules-'));
  const project = initializeControlFixture(root);
  const store = new ControlStore(root, { busyTimeoutMs: 1_000 });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const model = (now = at, config = configure()) => new ModelRules(store.connection, config, now);
  const add = (changes: ModelRuleEdit[], now = at) => store.write(() => model(now).set(changes, humanWrite));
  return { root, project, store, model, add };
}

const edit = (key: ModelRuleKey, content: ModelRuleOrder | ModelRulePolicy) => ({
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
  const keys = [modelRootKey('*'), ruleKey(project, owner)];
  const changes = keys.map(key => ({ ...edit(key, { prefix: [say], exclude: [], preferTo: [] }), reason: undefined }));
  const save = (rows: ModelRuleEdit[], reason?: string) => store.write(() => rules.set(rows, { ...humanWrite, reason }));
  const effects = () => db.prepare(`SELECT h.before_model_version_id AS previous, h.after_model_version_id AS id,
    v.reason, r.id AS reasonId, r.operation_id AS operation, r.body FROM change_history h
    JOIN change_reasons r ON r.id=h.reason_id JOIN model_rule_versions v ON v.id=h.after_model_version_id ORDER BY h.seq`).all();
  const body = 'Private update rationale';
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
  const initial = read({ kind: 'policy', project: null })[0]!;
  assert.equal(initial.reason.status, 'recorded');
  assert.deepEqual(rules.list({ text: 'Initial work types' }, () => true).rows, []);
  const next = changes.map(change => ({ ...change, ...revision(rules, change.key), reason: body }));
  assert.deepEqual(save(next).rows, []);
  assert.equal(db.prepare('SELECT count(*) AS n FROM change_reasons').get()!.n, 1);
  const updates = next.map(change => ({ ...change, content: { ...change.content, prefix: [spare] } }));
  db.exec(`CREATE TEMP TRIGGER refuse_second BEFORE INSERT ON change_history WHEN NEW.project IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'reject second effect'); END`);
  assert.throws(() => save(updates), /reject second effect/);
  db.exec('DROP TRIGGER refuse_second');
  assert.equal(effects().length, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM change_operations').get()!.n, 1);
  save(updates);
  const [, , first, second] = effects();
  assert.equal(first!.operation, second!.operation);
  assert.notEqual(first!.reasonId, second!.reasonId);
  assert.equal(first!.previous, receipt.rows[0]!.activeVersion);
  assert.deepEqual(read(keys[0]!)[0]!.reason, { status: 'recorded', source: 'user', text: body });
});

test('model rules can be saved and restored without a reason only by a human caller', t => {
  const { model, store } = fixture(t);
  const rules = model();
  const key = modelRootKey('*');
  const ai = { actor: 'coordinator', caller: { kind: 'coordinator', source: 'codex', conversation: 'change-order' } } as const;
  const row = { ...edit(key, { prefix: [say], exclude: [], preferTo: [] }), reason: undefined };
  assert.throws(() => store.write(() => rules.set([row], ai)), { code: 'invalid_input' });
  store.write(() => rules.set([row], humanWrite));
  store.write(() => rules.set([{ ...row, ...revision(rules, key), reason: undefined, content: { prefix: [spare], exclude: [], preferTo: [] } }], humanWrite));
  const restore = { key, ...revision(rules, key), to: 1, reason: undefined };
  assert.throws(() => store.write(() => rules.restore(restore, ai)), { code: 'invalid_input' });
  store.write(() => rules.restore(restore, humanWrite));
  assert.deepEqual(rules.get(key, undefined, undefined, true, () => true).history!.map(version => version.reason),
    [{ status: 'missing' }, { status: 'missing' }, { status: 'missing' }]);
});

test('a parent check outranks broader child orders, and only approval of every policy source moves the work row before policy', t => {
  const { root, project, model, add, store } = fixture(t);
  const task = seedFixtureTask(root, project, 'Implement the change');
  const folder = 'Quality/Code', target = { kind: 'check' as const, project: 'P1', check: 'K1', folder };
  store.write(db => addCatalogItem(db, task.id, folder));
  assert.throws(() => model().keyFor(task.id, project, 'owner', { item: 'C1' }), /requires --work/);
  assert.throws(() => model().keyFor(task.id, project, 'owner', { work: 'Unknown' }), (error: any) =>
    error.detail.works.length === 6 && error.detail.works.includes('実装'));
  const key = model().keyFor(task.id, project, 'owner', { work: '実装', item: 'C1' });
  assert.deepEqual(key, { ...owner, target });
  assert.deepEqual(model().commandKey({ project, role: 'owner', work: owner.work!, check: 'K1' }), ruleKey(project, key));
  assert.throws(() => model().commandKey({ project, role: 'owner', work: owner.work!, folder, check: 'K1' }), /Choose one/);
  const parent = ruleKey('P1', key);
  const deeper = { ...parent, target: { kind: 'folder', folder: `${folder}/Runtime` } } as const;
  const other = { ...parent, target: { kind: 'folder', folder: 'Operations' } } as const;
  const initial = add([
    edit(modelRootKey('*'), { prefix: [spare, 'stop'], exclude: [], preferTo: [] }),
    edit(ruleKey('P1', owner), { prefix: [effort], exclude: [], preferTo: [] }),
    edit(parent, { prefix: [say], exclude: [], preferTo: ['P1'] }),
    edit(deeper, { prefix: [say], exclude: [], preferTo: [] }),
    edit(other, { prefix: [say], exclude: [], preferTo: [] }),
  ]);
  const policy = { source: 'P1', project, key, prefix: [effort] };
  const input = (policyCandidates: ModelPickInputs['policyCandidates']) =>
    ({ project, key, input: { policyCandidates } });
  assert.deepEqual(model().select(input([policy])).record.candidates.map(c => c.source), ['preferred_work', 'request_policy', 'root']);
  assert.deepEqual(model().select(input([policy, { ...policy, source: project, prefix: [{ agent: 'pi' }] }]))
    .record.candidates.map(c => c.source), ['request_policy', 'request_policy', 'work', 'root']);
  const folders = add(['Quality', folder].map(folder => edit(
    { ...parent, project, target: { kind: 'folder', folder } }, { prefix: [effort], exclude: [], preferTo: [] },
  )));
  assert.equal(model().select(input([])).record.workVersion, initial.rows[2]?.activeVersion);
  assert.deepEqual(folders.hidden, []);
  const work = add([edit(ruleKey(project, owner), { prefix: [effort], exclude: [], preferTo: [] })]);
  assert.deepEqual(work.hidden, [ruleKey('P1', owner)]);
  const replaced = add([edit(ruleKey(project, { ...owner, work: null }), { prefix: [spare], exclude: [], preferTo: [] })]);
  assert.deepEqual(replaced.hidden, []);
  assert.equal(model().select({ project, key: { ...key, work: '設計', target: { ...target, folder: 'Other' } } }).record.workVersion,
    replaced.rows[0]!.activeVersion);
});

test('review specificity spans scopes and clearing an override only releases its own key', t => {
  const { project, model, add } = fixture(t);
  const base = { kind: 'order', project: null, role: 'review', work: '設計', target: null } as const;
  const folder = { ...base, target: { kind: 'folder', folder: 'UI/Phone' } } as const;
  const target = { kind: 'check', project: null, check: 'K3', folder: 'UI/Phone' } as const;
  const order = (row: typeof say | typeof spare) => ({ prefix: [row], exclude: [], preferTo: [] });
  const choose = (check: string) => model().select({ project, key: { role: 'review', work: base.work, target: { ...target, check } } });
  add([edit({ ...base, project }, order(effort)), edit(folder, order(say)), edit({ ...base, target }, order(spare)),
    edit({ ...folder, project, target: { kind: 'folder', folder: 'UI' } }, order(effort))]);
  assert.equal(choose('K3').rows[0]?.agent, 'codex');
  assert.equal(choose('K4').rows[0]?.values.model, 'sonnet');
  const key = { ...folder, project };
  const local = add([edit(key, order(effort))]).rows[0]!;
  assert.equal(choose('K4').rows[0]?.values.model, 'opus');
  add([{ ...edit(key, { cleared: true, prefix: [], exclude: [], preferTo: [] }), expectedVersion: 1, expectedActiveVersion: local.activeVersion }]);
  assert.equal(choose('K4').rows[0]?.values.model, 'sonnet');
  assert.equal(model().get(key, undefined, undefined, true).history?.length, 2);
});

test('an invalid project order rolls back the global edit in the same save', t => {
  const { project, model, add } = fixture(t);
  const root = modelRootKey('*');
  assert.throws(() => add([
    edit(root, { prefix: [say], exclude: [], preferTo: [] }),
    edit(ruleKey(project, owner), { prefix: [], exclude: [], preferTo: [] }),
  ]), /requires an order/);
  assert.equal(model().view(root).latestVersion, 0);
});

function revision(rules: ModelRules, key: ModelRuleKey) {
  const { latestVersion: expectedVersion, activeVersion: expectedActiveVersion } = rules.view(key);
  return { key, expectedVersion, expectedActiveVersion, reason: 'Update model settings' };
}

test('removing or restoring work names cannot strand a project override or revive it on re-registration', t => {
  const { project, model, add } = fixture(t);
  const rules = model();
  const policy = { kind: 'policy', project: null } as const;
  const work = 'Illustration';
  const selection: ModelWorkKey = { role: 'make', work, target: null };
  const key = ruleKey(project, selection);
  const initial = rules.view(policy).active!;
  const original = initial.content as ModelRulePolicy;
  const extended = { ...original, works: [...original.works, work] };
  add([edit(key, { prefix: [say], preferTo: [], exclude: [] }), { ...revision(rules, policy), content: extended }]);
  const before = revision(rules, policy);
  for (const change of [{ ...before, content: original }, { ...before, to: initial.version }]) {
    assert.throws(() => add([change]), (error: any) => error.code === 'invalid_input' &&
      error.detail.work === work && error.detail.reference.project === project);
    assert.deepEqual(revision(rules, policy), before);
    assert.equal(rules.select({ project, key: selection }).rows[0]?.values.model, 'sonnet');
  }
  add([{ ...before, to: initial.version }, { ...revision(rules, key), content: { cleared: true, prefix: [], exclude: [], preferTo: [] } }]);
  add([{ ...revision(rules, policy), content: extended }]);
  assert.equal(rules.select({ project, key: selection }).record.workVersion, null);
  assert.equal(rules.get(key, undefined, undefined, true).history?.length, 2);
});

test('a coordinator restore checks the final default order in either batch order and rolls back all versions', t => {
  for (const reverse of [false, true]) {
    const { model, add } = fixture(t);
    const rules = model();
    const root = modelRootKey('*'), coordinator = modelRootKey('coordinator');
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
  add([edit(modelRootKey('*'), { prefix: [spare, 'stop'], exclude: [], preferTo: [] }),
    edit(modelRootKey('coordinator'), { prefix: [say], exclude: [], preferTo: [] })]);
  modelRulesReadResultSchema.parse(model().list({ project: 'P1', editor: 'settings' }, () => true));
  assert.deepEqual(model().select({ project: null, key: { role: 'coordinator', work: null, target: null } }).rows.map(row => row.agent),
    ['claude', 'codex']);
});

test('a project Run can read the ancestor rule version listed by the CLI and is denied sibling rules', async t => {
  const w = callerWorkspace(t);
  const other = (await new ControlTaskCommands(w.root, { kind: 'human' }, { kind: 'human' }).create({
    kind: 'project', color: '#39659b', parentId: 'P1', userRequested: null, tasks: [{ title: 'Other project' }],
  })).tasks[0]!.id;
  const task = seedFixtureTask(w.root, w.project, 'List model rules');
  const placement = await assignResponsible(w.root, task, 'codex');
  const held = w.heldRun({ task: task.id, placementId: placement.id });
  const parent = ruleKey('P1', owner);
  const sibling = { ...parent, project: other };
  const url = await w.start();
  const batch = [parent, sibling].map(key => ({
    ...edit(key, { prefix: [spare], preferTo: [], exclude: [] }), reason: undefined,
  }));
  const receipt = await call(url, ['model', 'rules', 'set', '--changes', JSON.stringify(batch), '--reason', 'Shared private reason']);
  assert.equal(receipt.rows.length, 2);
  assert.doesNotMatch(JSON.stringify(receipt), /Shared private reason|content/);
  const run = (verb: string, ...args: string[]) => call(url, ['model', 'rules', verb, ...args], held.env);
  const listed = await run('list', '--project', parent.project, '--role', 'owner', '--text', 'Codex');
  assert.doesNotMatch(JSON.stringify(listed), /Shared private reason/);
  const listedParent = listed.rows.find((row: { key: ModelRuleKey }) => row.key.project === parent.project);
  assert.deepEqual(listedParent?.key, parent);
  const readVersion = await run('get', '--key', JSON.stringify(listedParent.key), '--version', '1');
  assert.equal(readVersion.version.id, listedParent.activeVersion);
  assert.deepEqual(readVersion.version.reason, { status: 'restricted' });
  const root = (await run('get', '--root')).rows[0];
  assert.deepEqual(root.key, modelRootKey('*'));
  assert.equal(root.activeVersion, null);
  assert.ok(root.availability.first);
  const preview = await run('preview', '--task', task.id, '--work', owner.work!);
  assert.equal(preview.workVersion, listedParent.activeVersion);
  assert.match(preview.summary, /\[work\]/);
  assert.equal(preview.candidates[0].effective.model, spare.values.model);
  await assert.rejects(run('list', '--project', other), { code: 'forbidden' });
  await assert.rejects(run('get', '--key', JSON.stringify(sibling), '--version', '1'), { code: 'forbidden' });
  await assert.rejects(run('preview', '--project', other), { code: 'forbidden' });
});

test('coordinator selection applies exclusions from its own root order', t => {
  const { add, model } = fixture(t);
  const root = add([edit(modelRootKey('coordinator'), {
    prefix: [say, spare, 'stop'], exclude: [{ agent: 'claude' }], preferTo: [],
  })]).rows[0]!;
  const { rows, record } = model().select({ project: null, key: { role: 'coordinator', work: null, target: null } });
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
  const key = { role: 'coordinator', work: null, target: null } as const;
  const store = new ControlStore(w.root);
  let runtime: ReturnType<typeof defaultCoordinatorAiStack>;
  try {
    store.write(db => new ModelRules(db, settings.config).set([
      edit({ kind: 'order', project: w.project, role: '*', work: null, target: null },
        { prefix: [say, 'stop'], exclude: [], preferTo: [] }),
      edit(modelRootKey('coordinator'), { prefix: [coordinator, 'stop'], exclude: [], preferTo: [] }),
    ], humanWrite));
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
  const key = modelRootKey('*');
  const normal = add([edit(key, { prefix: [say, spare], exclude: [{ agent: 'pi' }], preferTo: [] })]).rows[0]!;
  const temporary = add([{ ...edit(key, { prefix: [say, spare], exclude: [{ agent: 'claude' }], preferTo: [] }),
    expectedVersion: normal.latestVersion, expectedActiveVersion: normal.activeVersion, until }]).rows[0]!;
  const replaced = add([{ key, prefix: [spare, say, 'stop'], reason: 'Replace the root order',
    expectedVersion: temporary.latestVersion, expectedActiveVersion: temporary.activeVersion, replaceTemporary: true }]).rows[0]!;
  assert.equal(model().view(replaced.key).active?.state, 'normal');
  assert.deepEqual(model().view(replaced.key).active?.content, { prefix: [spare, say, 'stop'], exclude: [{ agent: 'pi' }], preferTo: [] });
});

test('trial versions require a concrete make rule, a normal fallback, and a valid reviewer', t => {
  const { project, add, model } = fixture(t);
  const key = ruleKey(project, { ...owner, role: 'make' });
  const base = edit(key, { prefix: [say], exclude: [], preferTo: [] });
  const trial = { ...base, until, trial: { reviewer: spare } };
  assert.throws(() => add([trial]), /existing normal version/);
  const normal = add([base]).rows[0]!;
  for (const wrongKey of [ruleKey(project, owner), { ...key, work: null }, modelRootKey('*')]) {
    const other = add([{ ...base, key: wrongKey }]).rows[0]!;
    assert.throws(() => add([{ ...trial, key: wrongKey, expectedVersion: 1, expectedActiveVersion: other.activeVersion }]),
      /project work rule for make/);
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
  const key = ruleKey(project, owner);
  add([
    edit(modelRootKey('*'), { prefix: [effort], exclude: [], preferTo: [] }),
    edit({ kind: 'policy', project }, { works: [], exclude: [], efforts: [{ agent: 'claude', model: 'sonnet', effort: 'medium' }] }),
    edit(key, { prefix: [{ agent: 'claude' }, 'stop'], exclude: [], preferTo: [] }),
  ]);
  const rules = model(at, settings);
  const listed = rules.list({}, () => true).rows;
  assert.deepEqual(listed.find(row => row.key.project === project && row.key.kind === 'order')?.unavailable, []);
  assert.equal(listed.filter(row => row.key.kind === 'order' && row.key.project === null).length, 1);
  assert.deepEqual(rules.select({ project, key: owner }).rows, [effort]);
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
  const change = { ...edit(child, { works: ['Report'], efforts: defaults('medium'), exclude: [] }),
    expectedVersion: initial.latestVersion, expectedActiveVersion: initial.activeVersion, until };
  const rejection = { code: 'invalid_input', message: /only change exclusions/ };
  for (const content of [{ ...change.content, works: ['Changed'] }, { ...change.content, efforts: defaults('low') }])
    assert.throws(() => add([{ ...change, content }]), rejection);
  assert.equal(model().view(child).latestVersion, initial.latestVersion);
  const temporary = add([change]).rows[0]!;
  assert.equal(model().view(temporary.key).expiry, 'ending');
  assert.deepEqual(model().view(temporary.key).active?.content, { works: ['Report'], efforts: defaults('medium'), exclude: [] });
  assert.deepEqual(select(model(), project).record.candidates.map(row => row.agent), ['pi', 'codex']);
  const after = select(model('2026-12-21T00:00:00.000Z'), project).record;
  assert.deepEqual(after.candidates.map(row => row.agent), ['codex']);
  assert.ok(after.policyVersions.includes(initial.activeVersion!));
});

test('the CLI rejects temporary work names and effort defaults without appending a version', async t => {
  const w = callerWorkspace(t);
  const url = await w.start();
  const cli = (verb: string, ...args: string[]) =>
    call(url, ['model', 'rules', verb, '--project', w.project, '--kind', 'policy', ...args]);
  const expiry = new Date(Date.now() + 60 * 60_000).toISOString();
  const options = ['--until', expiry, '--expected-version', '0', '--expected-active-version', 'null', '--reason', 'Temporary policy'];
  for (const args of [['--works', 'Build'], ['--efforts', '[]']])
    await assert.rejects(cli('set', ...options, ...args), { code: 'invalid_input', message: /only change exclusions/ });
  assert.equal((await cli('get')).rows[0].latestVersion, 0);
  const accepted = await cli('set', ...options, '--exclude', '[{"agent":"claude"}]');
  assert.equal(accepted.rows[0].latestVersion, 1);
  assert.equal((await cli('get')).rows[0].active.state, 'temporary');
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
  assert.equal(model().view(key).latest?.changeId, model().view(root).latest?.changeId);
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
  const restored = store.write(() => expired.restore({
    key, expectedVersion: 2, expectedActiveVersion: normal.activeVersion, to: 2, reason: 'Restore the prior order',
  }, humanWrite)).rows[0]!;
  assert.equal(expired.view(restored.key).active?.state, 'normal');
  assert.deepEqual(expired.view(restored.key).active?.content, { prefix: [effort], exclude: [], preferTo: [] });
  assert.throws(() => store.connection.exec('UPDATE model_rule_versions SET reason=reason'), /immutable/);
});

test('named invalid models and profiles report the configured choices without falling back', t => {
  const { model } = fixture(t);
  const rules = model();
  const input = { project: null, key: { ...owner, work: null } };
  assert.throws(() => rules.select({ ...input, userNamed: true, prefix: [{ agent: 'claude', values: { model: 'missing' } }] }),
    (error: any) => error.code === 'invalid_input' && error.detail.key === 'model' && error.detail.candidates.includes('opus'));
  assert.throws(() => rules.select({ ...input, placement: { prefix: null, profile: 'missing', userNamed: true, input: {} } }),
    (error: any) => error.code === 'invalid_input' && error.detail.agents.includes('claude'));
});

test('a history read checks the requested version, and a failed restore leaves the active order unchanged', t => {
  const { root, project, model, add, store } = fixture(t);
  const key = ruleKey(project, owner);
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
  assert.throws(() => store.write(() => removedModel.restore(restore, humanWrite)), /unavailable launch candidates/);
  const missingCommand = model(at, configure(JSON.stringify({ agents: { claude: { command: join(root, 'missing') }, codex: {} } })));
  assert.equal(missingCommand.get(key, 1).rows[0]?.availability?.candidates[0]?.status, 'unavailable');
  assert.throws(() => store.write(() => missingCommand.restore(restore, humanWrite)), /no eligible launch candidates/);
  const disabled = model(at, configure('agents: {claude: {enabled: false}, codex: {}}'));
  assert.throws(() => store.write(() => disabled.restore(restore, humanWrite)), /no eligible launch candidates/);
  assert.equal(disabled.view(key).activeVersion, second.activeVersion);

  const mixed = add([{ ...edit(key, { prefix: [say, spare, 'stop'], exclude: [], preferTo: [] }),
    expectedVersion: 2, expectedActiveVersion: second.activeVersion }]).rows[0]!;
  store.write(() => disabled.restore({ ...restore, expectedVersion: 3, expectedActiveVersion: mixed.activeVersion, to: 3 }, humanWrite));
  assert.equal(disabled.view(key).unavailable[0]?.agent, 'claude');
  assert.equal(disabled.select({ project, key: owner }).rows[0]?.agent, 'codex');
});

test('work selection reaches the workspace order when no row matches or all its choices are excluded, up to stop', t => {
  const { project, model, add } = fixture(t);
  const key = ruleKey(project, owner);
  const rules = model();
  const select = () => rules.select({ project, key: owner, requireCandidate: false });
  add([edit(modelRootKey('*'), { prefix: [spare, 'stop'], exclude: [], preferTo: [] })]);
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

test('individual CLI options edit and restore work rules, record policy precedence, and reject mixed input', async t => {
  const w = callerWorkspace(t);
  const task = seedFixtureTask(w.root, w.project, 'Build the feature');
  const store = new ControlStore(w.root);
  try { store.write(db => addCatalogItem(db, task.id, 'Quality/Code')); }
  finally { store.close(); }
  const url = await w.start();
  const cli = (verb: string, ...args: string[]) => call(url, ['model', 'rules', verb, ...args]);
  await cli('set', '--project', w.project, '--works', 'Build,Write',
    '--efforts', '[{"agent":"codex","model":"gpt-6.2-sol","effort":"high"}]',
    '--expected-version', '0', '--expected-active-version', 'null', '--reason', 'Register project work');
  const flags = ['--project', w.project, '--role', 'owner', '--work', 'Build'];
  const create = ['--expected-version', '0', '--expected-active-version', 'null', '--reason', 'Use a project order'];
  const first = await cli('set', ...flags, '--ai-stack', JSON.stringify([spare]), '--prefer-to', w.project, ...create);
  const policy = { source: w.project, project: w.project, key: { ...owner, work: 'Build' }, prefix: [say] };
  const preview = await cli('preview', '--project', w.project, '--work', 'Build', '--policy-candidates', JSON.stringify([policy]));
  assert.equal(preview.candidates[0].source, 'preferred_work');
  assert.match(preview.summary, /\[preferred_work\]/);
  assert.equal(preview.candidates[0].effective.effort, 'high');
  assert.equal(preview.availability.candidates[0].agent, spare.agent);
  const version = String(first.rows[0].activeVersion);
  const updated = await cli('set', ...flags, '--exclude', '[{"agent":"claude"}]',
    '--expected-version', '1', '--expected-active-version', version, '--reason', 'Limit the reserve');
  assert.deepEqual((await cli('get', ...flags)).rows[0].active.content.prefix, [spare]);
  assert.deepEqual((await cli('get', ...flags, '--version', '1')).version.content.exclude, []);
  const restored = await cli('restore', ...flags, '--to', '1', '--expected-version', '2',
    '--expected-active-version', String(updated.rows[0].activeVersion), '--reason', 'Restore the first order');
  assert.deepEqual((await cli('get', ...flags)).rows[0].active.content.preferTo, [w.project]);
  await assert.rejects(cli('set', ...flags, '--key', JSON.stringify(first.rows[0].key), '--ai-stack', '[]', ...create), /--key on its own/);
  await assert.rejects(cli('set', ...flags, '--content', JSON.stringify({ prefix: [spare] }), '--exclude', '[]', ...create), /individual content options/);
  await assert.rejects(cli('get', '--project', w.project), /identify one rule/);
  const withItem = ['--task', task.id, '--work', 'Build', '--item', 'C1'];
  const assign = ['agent', 'assign', ...withItem, '--role', 'responsible', '--expected-task-hash', currentTaskHash(w.root, task.id)];
  await assert.rejects(call(url, [...assign, '--profile', 'missing']), (error: any) =>
    error.code === 'invalid_input' && error.detail.agents.includes(spare.agent));
  const { agent: { placement } } = await call(url, assign);
  const catalog = await cli('get', ...flags, '--check', 'K1');
  assert.equal(catalog.rows[0].key.target.check, 'K1');
  assert.deepEqual((await cli('preview', ...withItem)).key.target, catalog.rows[0].key.target);
  const { rows: available } = await cli('list', '--project', w.project, '--available');
  assert.ok(available.some((row: any) => row.activeVersion === restored.rows[0].activeVersion));
  assert.ok(available.every((row: any) => row.availability.first));
  await assert.rejects(call(url, ['task', 'request', ...withItem, '--expected-task-hash', currentTaskHash(w.root, task.id),
    '--expected-placement-revision', String(placement.revision), '--instruction-file', '-', '--ai-stack',
    '[{"agent":"claude","values":{"model":"missing"}}]'], {}, 'Build the feature'),
    (error: any) => error.code === 'invalid_input' && error.detail.candidates.includes('opus'));

});
