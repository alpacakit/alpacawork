import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { modelOrderKey, type HistoryRestorePlan, type ModelRuleEdit, type ModelRuleKey } from '@alpacawork/contract';
import { applyChangeRestore, listChangeHistory, planChangeRestore, readChangeHistory } from '@alpacawork/backend/test-dist/control/change-history.js';
import { ModelRules, modelRootKey } from '@alpacawork/backend/test-dist/control/model-rules.js';
import { withControlWrite } from '@alpacawork/backend/test-dist/control/task-transition.js';
import { readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { ControlStore } from '@alpacawork/db';
import { initializeControlFixture, seedFixtureWorkRows } from './helpers/control-fixture.ts';
import { writeFixtureAgentConfig } from './helpers/model-rules-fixture.ts';

const human = { actor: 'human', caller: { kind: 'human' } } as const;
const claude = { agent: 'claude', values: { model: 'sonnet' } };
const codex = { agent: 'codex', values: { model: 'gpt-6.2-sol' } };
const order = (...prefix: unknown[]) => ({ prefix, preferTo: [] }) as never;
const row = (name: string, parent: string | null = null) => ({ name, parent, description: '', deleted: false });

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-model-restore-'));
  const project = initializeControlFixture(root);
  writeFixtureAgentConfig(join(root, 'config.yaml'), { agents: { claude: {}, codex: {} } }, {});
  const store = new ControlStore(root, { busyTimeoutMs: 1_000 });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  seedFixtureWorkRows(store);
  const settings = readAgentsSettings(root);
  assert.ok(settings.ok);
  const rules = (at?: string) => new ModelRules(store.connection, settings.config, at);
  const save = (edits: (Partial<ModelRuleEdit> & { key: ModelRuleKey })[], at?: string) => store.write(() => {
    const model = rules(at);
    return model.set(edits.map(edit => {
      const { latestVersion: expectedVersion, activeVersion: expectedActiveVersion } = model.view(edit.key);
      return { expectedVersion, expectedActiveVersion, ...edit } as ModelRuleEdit;
    }), human);
  });
  const entries = () => store.read(db => listChangeHistory(db, { kind: 'model-rule', limit: 50 })).entries;
  const plan = (mode: 'undo' | 'point', seq = entries()[0]!.seq) => store.read(db => planChangeRestore(db, root, { seq, mode }));
  const apply = (planned: HistoryRestorePlan) => withControlWrite(root, tx => applyChangeRestore(tx, root, {
    seq: planned.request.seq, mode: planned.request.mode, token: planned.token, reason: 'Put the models back',
    items: planned.items.filter(item => item.status === 'ready').map(item => ({ seq: item.entry.seq, expected: item.expected })),
  }, { kind: 'human' }));
  const active = (key: ModelRuleKey, at?: string) => rules(at).view(key).active;
  return { root, project, store, rules, save, entries, plan, apply, active };
}

test('undoing a change to an order saves the order before it, and names both in History', t => {
  const { save, plan, apply, active, entries, store, root } = fixture(t);
  const key = modelOrderKey(null, 'W1');
  save([{ key, content: order(claude) }]);
  save([{ key, content: order(codex) }]);
  const planned = plan('undo');
  assert.equal(planned.items[0]!.status, 'ready');
  assert.deepEqual(planned.items[0]!.changes.map(change => change.label), ['modelOrder']);
  assert.equal(apply(planned).restored.length, 1);
  assert.deepEqual(active(key)?.content, order(claude));
  const [latest] = entries();
  assert.equal(latest!.action, 'restored');
  assert.equal(store.read(db => readChangeHistory(db, root, latest!.seq, () => true)).reason.status, 'recorded');
});

test('undoing the first save of an order leaves the place with no order of its own', t => {
  const { project, save, plan, apply, active, rules } = fixture(t);
  const key = modelOrderKey(project, 'W1'), common = modelOrderKey(null, 'W1'), root = modelRootKey();
  save([{ key: common, content: order(claude) }]);
  save([{ key, content: order(codex) }]);
  apply(plan('undo'));
  assert.equal(active(key), null);
  assert.equal(rules().select({ project, key: { coordinator: false, work: 'W1', target: null } }).rows[0]?.agent, 'claude');
  save([{ key: root, content: order(codex) }]);
  apply(plan('undo'));
  assert.deepEqual((active(root)?.content as { prefix: unknown[] }).prefix, []);
});

test('undoing an order with an end puts back the one that lasts, not a temporary one before it', t => {
  const { save, plan, apply, active } = fixture(t);
  const key = modelOrderKey(null, 'W1'), until = new Date(Date.now() + 86_400_000).toISOString();
  save([{ key, content: order(claude) }]);
  save([{ key, content: order(codex), until }]);
  assert.equal(active(key)?.state, 'temporary');
  apply(plan('undo'));
  assert.equal(active(key)?.state, 'normal');
  assert.deepEqual(active(key)?.content, order(claude));
  // The lasting order comes back by itself once the end passes.
  save([{ key, content: order(codex), until }]);
  assert.deepEqual(active(key, new Date(Date.now() + 2 * 86_400_000).toISOString())?.content, order(claude));
});

test('undoing a work row change puts back its name, a deleted row, and removes a new one unless it is in use', t => {
  const { project, save, plan, apply, active } = fixture(t);
  const key = { kind: 'row', project: null, work: 'W5' } as const;
  save([{ key, content: row('Build') }]);
  save([{ key, content: row('Make') }]);
  apply(plan('undo'));
  assert.equal((active(key)?.content as { name: string }).name, 'Build');
  save([{ key, content: { ...row('Build'), deleted: true } }]);
  assert.equal(plan('undo').items[0]!.status, 'ready');
  apply(plan('undo'));
  assert.deepEqual(active(key)?.content, row('Build'));
  const added = { ...key, work: 'W6' };
  save([{ key: added, content: row('Audit') }]);
  const planned = plan('undo');
  const override = modelOrderKey(project, 'W6');
  save([{ key: override, content: order(claude) }]);
  const undoRow = plan('undo', planned.request.seq);
  assert.throws(() => apply(undoRow), (error: any) => error.detail.kind === 'work_in_use');
  save([{ key: override, content: { prefix: [], preferTo: [], cleared: true } }]);
  apply(planned);
  assert.equal((active(added)?.content as { deleted?: boolean } | undefined)?.deleted ?? true, true);
});

test('a later change to the same rule stops an undo, and a point in time puts several rules back together', t => {
  const { save, plan, apply, active, entries } = fixture(t);
  const parent = { kind: 'row', project: null, work: 'W5' } as const, child = { ...parent, work: 'W6' };
  const key = modelOrderKey(null, 'W1');
  save([{ key, content: order(claude) }]);
  const point = entries()[0]!.seq;
  save([{ key, content: order(codex) }]);
  const middle = entries()[0]!.seq;
  save([{ key, content: order(codex, claude) }]);
  assert.equal(plan('undo', middle).items[0]!.status, 'changed-later');
  // The rows were added together: neither can go while the other stays, so they are removed in one save.
  save([{ key: parent, content: row('Build') }, { key: child, content: row('Detail', 'W5') }]);
  const planned = plan('point', point);
  assert.equal(planned.items.length, 3);
  assert.equal(apply(planned).restored.length, 3);
  assert.deepEqual(active(key)?.content, order(claude));
  assert.deepEqual(plan('point', point).items, []);
});
