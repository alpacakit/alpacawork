import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearedModelOrder, modelOrderKey, modelRowRemoval, modelRowRestoration, projectModelReset, recommendedModelEdits,
  type ModelRuleKey, type ModelRuleVersion, type ModelRuleView, type RecommendedModelRow,
} from '@alpacawork/contract';
import { parseAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { recommendedModelRows } from '@alpacawork/backend/test-dist/control/recommended-model-rows.js';

const row = (work: string, project: string | null = null) => ({ kind: 'row', work, project }) as const;
const definition = (name: string, parent: string | null = null) => ({ name, parent, deleted: false, description: '' });
const order = { prefix: [{ agent: 'claude', values: { model: 'opus' } }], exclude: [], preferTo: [] };
const time = '2026-12-21T10:00:00Z';
let id = 0;
const version = (key: ModelRuleKey, content: ModelRuleVersion['content'], fields: Partial<ModelRuleVersion> = {}): ModelRuleVersion =>
  ({ id: ++id, key, content, version: 1, state: 'normal', expiresAt: null, returnVersion: null, trial: null,
    origin: 'user', createdAt: time, changeId: 'original', ...fields });
const view = (latest: ModelRuleVersion): ModelRuleView =>
  ({ key: latest.key, latest, active: latest, latestVersion: latest.version, activeVersion: latest.id,
    expiry: null, unavailable: [], reviewTarget: false });

test('recommended candidates omit missing and disabled profiles, rejected models, and an empty stop', () => {
  const config = parseAgentsSettings('agents: {claude: {}, codex: {enabled: false}, agy: {params: {model: [gemini-helium]}}}');
  const rows = recommendedModelRows(config, 'en');
  const orderFor = (name: string) => rows.find(row => row.path.at(-1) === name)?.prefix;
  assert.deepEqual(orderFor('Think'), order.prefix);
  assert.deepEqual(orderFor('Writing'), []);
  assert.deepEqual(orderFor('Use a browser'), []);
  assert.deepEqual(orderFor('Do'), []);
});

test('recommended defaults leave the saved default and coordinator orders in place', () => {
  const defaultOrder = view(version(modelOrderKey(null), order));
  const coordinator = view(version(modelOrderKey(null, null, null, true), {
    ...order, prefix: [{ agent: 'claude', values: { model: 'sonnet' } }],
  }));
  const recommended: RecommendedModelRow[] = [{ path: ['Build'], description: '', prefix: [] }];
  const edits = recommendedModelEdits(recommended, [defaultOrder, coordinator], 'W1');
  assert.deepEqual(edits.map(edit => edit.key), [row('W1')]);
});

test('reset matches both names of a path and retains project overrides of kept rows', () => {
  const recommended: RecommendedModelRow[] = [
    { path: ['Build'], description: '', prefix: order.prefix },
    { path: ['Build', 'Verify'], description: 'Check the result', prefix: [] },
  ];
  const root = row('W9'), nested = row('W18'), extra = row('W22');
  const rootOrder = modelOrderKey(null, root.work);
  const check = modelOrderKey(null, root.work, { kind: 'folder', folder: 'Checks' });
  const override = modelOrderKey('P1', root.work);
  const coordinator = modelOrderKey(null, null, null, true);
  const affected = recommendedModelEdits(recommended, [
    view(version(root, definition('Build'))), view(version(nested, definition('Verify', 'W9'))),
    view(version(extra, definition('Verify'))), view(version(check, order)), view(version(override, order)),
    view(version(coordinator, order)), view(version(rootOrder, order)),
  ], 'W31');
  assert.deepEqual(affected.map(edit => edit.key), [nested, extra, check]);
  assert.ok(affected.some(edit => edit.key === extra && 'content' in edit && 'deleted' in edit.content && edit.content.deleted));
  assert.ok(affected.some(edit => edit.key.kind === 'order' && edit.key.target?.kind === 'folder' && 'content' in edit && 'cleared' in edit.content && edit.content.cleared));

  const fresh = recommendedModelEdits(recommended, [view(version(root, definition('Build')))], 'W31');
  assert.ok(fresh.some(edit => edit.key.work === 'W31' && 'content' in edit && 'parent' in edit.content && edit.content.parent === root.work));
});

test('rows saved in another language are renamed, not replaced', () => {
  const config = parseAgentsSettings('agents: {claude: {}}');
  const seeded = recommendedModelEdits(recommendedModelRows(config, 'ja'), [], 'W1');
  const views = seeded.flatMap(edit => 'content' in edit ? [view(version(edit.key, edit.content))] : []);
  const edits = recommendedModelEdits(recommendedModelRows(config, 'en'), views, 'W31');
  assert.deepEqual(edits.map(edit => edit.key.kind === 'row' && edit.key.work), seeded.filter(edit => edit.key.kind === 'row').map(edit => edit.key.work));
  assert.deepEqual(recommendedModelEdits(recommendedModelRows(config, 'ja'), views, 'W31'), []);
});

test('deletion collects children, their check settings, and project overrides, and keeps each row’s own order', () => {
  const parent = row('W1'), child = row('W2', 'P1'), unrelated = row('W3');
  const ownOrder = modelOrderKey('P1', child.work);
  const projectOrder = modelOrderKey('P1', parent.work);
  const defaultOrder = modelOrderKey('P1');
  const check = modelOrderKey('P1', child.work, { kind: 'folder', folder: 'Checks' });
  const views = [
    view(version(parent, definition('Build'))), view(version(child, definition('Review', parent.work))),
    view(version(unrelated, definition('Other'))),
    ...[ownOrder, projectOrder, defaultOrder, check].map(key => view(version(key, order))),
  ];
  assert.deepEqual(modelRowRemoval([parent], views).map(edit => edit.key), [parent, child, projectOrder, check]);
  assert.deepEqual(projectModelReset('P1', views).map(edit => edit.key), [child, check, projectOrder, defaultOrder]);
});

test('restoring a child includes its deleted parent and the same deletion’s normal settings', () => {
  const parent = row('W1'), child = row('W2', 'P1'), removedEarlier = row('W3');
  const original = [
    version(parent, definition('Build')), version(child, definition('Review', parent.work)),
    version(removedEarlier, definition('Earlier', parent.work)),
  ];
  const projectOrder = modelOrderKey('P1', parent.work);
  const onlyTemporary = modelOrderKey('P1', child.work);
  const normal = version(projectOrder, order);
  const trial = version(projectOrder, order, { version: 2, state: 'trial', returnVersion: normal.version });
  const temporary = version(onlyTemporary, order, { state: 'temporary' });
  const deleted = original.map((before, index) => version(before.key, { ...before.content, deleted: true } as ModelRuleVersion['content'],
    { version: 2, changeId: index === 2 ? 'earlier-delete' : 'delete' }));
  const current = [...deleted, ...[trial, temporary].map(before => version(before.key, clearedModelOrder,
    { version: before.version + 1, changeId: 'delete' }))];
  const prior = [...original, normal, trial, temporary];
  const lookup = (key: ModelRuleKey, number: number) => prior.find(item => item.key === key && item.version === number) ?? null;
  const result = modelRowRestoration(deleted[1]!, current, lookup, value => value);
  assert.deepEqual(result.map(({ before }) => before), [original[0], original[1], normal]);
});
