import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { modelOrderKey, modelRuleRowSchema, type ModelRowKey } from '@alpacawork/contract';
import { ControlStore, holdControlWriter } from '@alpacawork/db';
import { recordModelRuleHistory, startChangeOperation } from '../../apps/backend/test-dist/control/change-history-record.js';
import { nextModelWorkNumber } from '../../apps/backend/test-dist/control/model-rules.js';
import { inspectExecution } from '../../apps/backend/test-dist/runs/execution-control.js';

const moves = [
  ['調べ物', '実行する', '調べ物', '記録やコードを読んで、事実・原因・影響範囲を確かめるときに使います。'],
  ['設計', '考える', '設計', '要件を基に、仕組みや構成を決めるときに使います。'],
  ['実装', '実行する', '実装', '決まった要件や設計に沿って、コードや設定を作る・直すときに使います。'],
  ['文章', '実行する', '文章と文言', '画面の文言、利用者向けの説明文、翻訳を作る・直すときに使います。'],
  ['簡単な作業', '実行する', '簡単な作業', '範囲が小さく、判断を含まず、元に戻せる作業に使います。'],
  ['ブラウザ', '実行する', 'ブラウザ操作', 'ログイン中のサイトの画面を見る・操作するときに使います。'],
] as const;
const changeId = 'initial-work-row-layout';
const reason = 'Set up the initial work row hierarchy';

function plan(db: DatabaseSync, root: string) {
  const { unfinishedRuns, contractUsers, runtimeUsers, unpublishedStops } = inspectExecution({ root, connection: db });
  if (unfinishedRuns.length || contractUsers.length || runtimeUsers.length || unpublishedStops)
    throw new Error('Finish all Runs and settle execution receipts before applying the patch');
  if (db.prepare('SELECT 1 FROM model_rule_versions WHERE change_id=?').get(changeId))
    return [];
  const latest = db.prepare(`SELECT id, work, version, project, content FROM model_rule_versions
    WHERE kind='row' AND (work, version) IN (SELECT work, max(version) FROM model_rule_versions WHERE kind='row' GROUP BY work)`).all();
  const rows = latest.map(row => ({
    id: Number(row.id), work: String(row.work), version: Number(row.version), project: row.project,
    content: modelRuleRowSchema.parse(JSON.parse(String(row.content))),
  })).filter(row => !row.content.deleted);
  const topLevel = (name: string) =>
    rows.find(row => row.project === null && row.content.parent === null && row.content.name === name);
  const parents = new Map(['指揮する', '考える', '実行する', '点検する'].map(name => {
    const row = topLevel(name);
    if (!row) throw new Error(`Required workspace row is missing: ${name}`);
    return [name, row.work] as const;
  }));
  let next = nextModelWorkNumber(db);
  return moves.map(([from, group, name, description]) => {
    const row = topLevel(from);
    const parent = parents.get(group)!;
    if (row && rows.some(child => child.content.parent === row.work))
      throw new Error(`Cannot move a row that contains other rows: ${from}`);
    if (rows.some(row => row.content.parent === parent && row.content.name === name))
      throw new Error(`Destination already exists: ${group}/${name}`);
    const work = row?.work ?? `W${next++}`;
    const browser = from === 'ブラウザ';
    if (browser && db.prepare(`SELECT 1 FROM model_rule_versions
      WHERE kind='order' AND work=? AND project IS NULL AND target IS NULL`).get(work))
      throw new Error('The browser row already has an order');
    return { row, work, content: { name, description, parent, deleted: false },
      before: row ? from : null, after: `${group}/${name}`, browser };
  });
}

export function applyModelRowLayout(db: DatabaseSync, root: string) {
  const changes = plan(db, root);
  if (!changes.length) return changes;
  const at = Date.now();
  const actor = { kind: 'system' };
  const op = startChangeOperation(db, { at, actor, kind: 'model-rule' });
  const reasonId = op.addReason({ source: 'system', text: reason });
  const insert = db.prepare(`INSERT INTO model_rule_versions
    (kind, project, coordinator, work, version, content, state, origin, change_id, created_at)
    VALUES (?, NULL, 0, ?, ?, ?, 'normal', 'automatic', ?, ?)`);
  for (const { row, work, content, after, browser } of changes) {
    const key: ModelRowKey = { kind: 'row', project: null, work };
    const save = (snapshot: { key: ModelRowKey | ReturnType<typeof modelOrderKey>; content: object;
      version: number; beforeVersionId: number | null; action: 'created' | 'updated' }) => {
      const afterVersionId = Number(insert.run(snapshot.key.kind, work, snapshot.version, JSON.stringify(snapshot.content),
        changeId, new Date(at).toISOString()).lastInsertRowid);
      recordModelRuleHistory(db, { at, actor, project: null, title: after, targetId: JSON.stringify(snapshot.key),
        action: snapshot.action, beforeVersionId: snapshot.beforeVersionId, afterVersionId, reasonId });
    };
    save({ key, content, version: (row?.version ?? 0) + 1, beforeVersionId: row?.id ?? null, action: row ? 'updated' : 'created' });
    if (browser) save({ key: modelOrderKey(null, work), version: 1, beforeVersionId: null, action: 'created',
      content: { prefix: [{ agent: 'claude-chrome' }, 'stop'], exclude: [], preferTo: [] } });
  }
  return changes;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [workspace, flag, ...extra] = process.argv.slice(2);
  if (!workspace || !isAbsolute(workspace) || flag !== undefined && flag !== '--apply' || extra.length)
    throw new Error('Usage: node scripts/data-patches/model-row-tree.ts /absolute/workspace [--apply]');
  const root = resolve(workspace);
  const release = holdControlWriter(root);
  try {
    const store = new ControlStore(root, { busyTimeoutMs: 1000 }, flag !== '--apply');
    try {
      const changes = flag === '--apply' ? store.write(db => applyModelRowLayout(db, root)) : store.read(db => plan(db, root));
      console.log(JSON.stringify({ workspace: root, applied: flag === '--apply',
        rows: changes.map(({ work, before, after, browser }) => ({ id: work, before, after, browser })) }));
    } finally { store.close(); }
  } finally { release(); }
}
