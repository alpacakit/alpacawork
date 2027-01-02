import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearedModelOrder, modelOrderKey, modelRowRemoval, modelRowRestoration, projectModelReset,
  type ModelRuleKey, type ModelRuleVersion, type ModelRuleView,
} from '@alpacawork/contract';
import { parseAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { modelSamples } from '@alpacawork/backend/test-dist/control/model-samples.js';

const row = (work: string, project: string | null = null) => ({ kind: 'row', work, project }) as const;
const definition = (name: string, parent: string | null = null) => ({ name, parent, deleted: false, description: '' });
const order = { prefix: [{ agent: 'claude', values: { model: 'opus' } }], preferTo: [] };
const time = '2026-12-21T10:00:00Z';
let id = 0;
const version = (key: ModelRuleKey, content: ModelRuleVersion['content'], fields: Partial<ModelRuleVersion> = {}): ModelRuleVersion =>
  ({ id: ++id, key, content, version: 1, state: 'normal', expiresAt: null, returnVersion: null, trial: null,
    origin: 'user', createdAt: time, changeId: 'original', ...fields });
const view = (latest: ModelRuleVersion): ModelRuleView =>
  ({ key: latest.key, latest, active: latest, latestVersion: latest.version, activeVersion: latest.id,
    expiry: null, unavailable: [], reviewTarget: false });

test('samples leave out missing and disabled profiles, rejected models, and a row left without a model', () => {
  const orders = (agents: string) => modelSamples(parseAgentsSettings(`agents: ${agents}`), 'en')
    .map(({ name, prefix }) => [name, ...prefix.map(row => row !== 'stop' && row.values?.model)]);
  assert.deepEqual(orders('{claude: {}, codex: {enabled: false}}'), [['Research', 'sonnet'], ['Check', 'opus'], ['Small tasks', 'haiku']]);
  assert.deepEqual(orders('{claude: {params: {model: [opus]}}}'), [['Check', 'opus']]);
  assert.deepEqual(orders('{agy: {}}'), []);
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
