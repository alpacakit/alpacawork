import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { modelRuleOrderSchema, modelRulesResultSchema, placementModelPickSchema, requestModelPickSchema } from '@alpacawork/contract';
import { ControlStore } from '@alpacawork/db';
import { maintenance } from '@alpacawork/backend/test-dist/maintenance.js';
import { ModelRules } from '@alpacawork/backend/test-dist/control/model-rules.js';
import { readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { readChangeHistory } from '@alpacawork/backend/test-dist/control/change-history.js';
import { createModelRowMigrationScene } from '../scripts/dev-fixtures/model-row-migration-scene.ts';
import { initializeControlFixture } from './helpers/control-fixture.ts';

test('a fresh workspace starts with just the four root work rows', t => {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-model-seeds-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initializeControlFixture(root);
  const store = new ControlStore(root);
  try {
    const names = store.connection.prepare(`SELECT content->>'$.name' AS name FROM model_rule_versions
      WHERE kind='row' AND content->>'$.parent' IS NULL ORDER BY work`).all().map(row => row.name);
    assert.deepEqual(names, ['指揮する', '考える', '実行する', '点検する']);
  } finally { store.close(); }
});

test('the preceding model schema migrates orders, row descriptions, frozen choices and history together', async t => {
  const home = mkdtempSync(join(tmpdir(), 'alpacawork-model-migration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'workspace');
  createModelRowMigrationScene(root);
  await maintenance(root, 'migrate');
  const store = new ControlStore(root);
  t.after(() => store.close());
  const settings = readAgentsSettings(root);
  if (!settings.ok) throw settings.error;
  const db = store.connection;
  const rules = new ModelRules(db, settings.config);
  const globalRows = rules.list({ editor: 'settings' }, () => true).rows;
  const workNames = globalRows.filter(row => row.key.kind === 'row').map(row => (row.active?.content as { name: string }).name);
  assert.ok(workNames.includes('実装'), 'An old initial name used by a project order and saved requests is retained');
  assert.ok(!workNames.includes('設計'), 'An untouched old initial name is omitted');
  const work = rules.commandKey({ project: 'P2', work: '実装' });
  const key = rules.keyFor('T3', 'P2', { work: '実装' });
  const saved = rules.get(work);
  assert.deepEqual(modelRuleOrderSchema.parse(saved.rows[0]?.active?.content), {
    prefix: [{ agent: 'claude', values: { model: 'opus' } }, 'stop'],
    preferTo: ['P2'],
  });
  assert.equal(rules.preview({ project: 'P2', key }).candidates[0]?.effective.model, 'opus');
  const custom = rules.get(rules.commandKey({ project: 'P2', work: '集計' }));
  assert.equal(custom.definition?.active?.content && 'description' in custom.definition.active.content
    && custom.definition.active.content.description, '集めて数える');
  const snapshot = (table: 'placements' | 'requests') =>
    JSON.parse(String(db.prepare(`SELECT model_pick FROM ${table}`).get()!.model_pick));
  const placement = placementModelPickSchema.parse(snapshot('placements'));
  const request = requestModelPickSchema.parse(snapshot('requests'));
  assert.deepEqual(placement.key, key);
  assert.deepEqual(request.key, key);
  assert.equal(placement.input.work, work.work);
  assert.equal(request.inputs.request.policyCandidates?.[0]?.key.work, work.work);
  assert.equal(request.workVersion, saved.rows[0]?.activeVersion);
  assert.equal(request.inputs.workSelector, '実装');
  assert.deepEqual(request.excluded.map(row => [row.rank, row.excludedBy.source]), [[1, 'placement'], [3, 'unavailable']],
    'What a saved order set aside is dropped; what the placement set aside or could not start stays in order');
  const operation = db.prepare("SELECT response_json, fingerprint FROM cli_operations WHERE op_id='model-save'").get()!;
  assert.equal(operation.fingerprint, 'synthetic-fingerprint');
  assert.deepEqual(modelRulesResultSchema.parse(JSON.parse(String(operation.response_json))).rows,
    [{ key: work, latestVersion: 1, activeVersion: saved.rows[0]?.activeVersion }]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM change_history WHERE kind='model-rule'").get()?.n, 1);
  const seq = Number(db.prepare("SELECT seq FROM change_history WHERE kind='model-rule'").get()?.seq);
  assert.deepEqual(readChangeHistory(db, root, seq, () => true).modelKey, work);
  assert.equal(db.prepare(`SELECT count(*) AS n FROM model_rule_versions
    WHERE kind='order' AND json_type(content,'$.exclude') IS NOT NULL`).get()?.n, 0);
  assert.throws(() => db.prepare("UPDATE model_rule_versions SET content='{}' WHERE id=1").run(), /immutable/);
  assert.throws(() => db.prepare("UPDATE requests SET model_pick=NULL WHERE id='request'").run(), /immutable/);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
