import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readStats } from '@alpacawork/backend/test-dist/analysis/stats-read.js';
import { analysisStatsInput, analysisStatsViewSchema, type AnalysisStatsInput } from '@alpacawork/contract/analysis';
import { removeWorkspace } from '../scripts/dev-fixtures/fixture.ts';
import { createStatsScene } from '../scripts/dev-fixtures/stats-scene.ts';

const parent = mkdtempSync(join(tmpdir(), 'analysis-stats-'));
const root = createStatsScene(join(parent, 'workspace'), Date.parse('2026-10-12T16:00:00Z'));
after(() => { removeWorkspace(root); rmdirSync(parent); });
const week = { period: '7d', end: '2026-10-12' } as const;
const read = async (input: AnalysisStatsInput) => analysisStatsViewSchema.parse(
  await readStats(root, analysisStatsInput.parse(input), { kind: 'human' }, 'UTC'));
const check = { by: 'check', key: 'P' + 1 + '/K1', ...week } as const;

test('first OK keeps earlier NGs, skips stale pins and later reopenings and averages complete paths per metric', async () => {
  const { detail, trend } = await read(check);
  const { row, models, distribution } = detail!;
  assert.deepEqual([row.ok, row.ng, row.items, row.tasks, row.tokens, row.missingTokens], [7, 5, 8, 8, 11100, 1]);
  assert.deepEqual(models.map(m => [m.tokens, m.missingTokens]), [[6000, 1], [5100, 0]]);
  assert.deepEqual(row.firstOk, { eligible: 8, reached: 7, attempts: 10 / 7, retries: 3 / 7, switched: 2,
    runMs: 970000 / 7, tokens: 8500 / 6, missingTokens: 1, missingRunMs: 0 });
  assert.deepEqual(distribution, [{ attempts: 1, items: 4 }, { attempts: 2, items: 3 }, { attempts: 0, items: 1 }]);
  assert.deepEqual(models.map(m => [m.effort, m.count, m.firstOk?.reached, m.firstOk?.switched]),
    [['medium', 7, 5, 2], ['high', 5, 2, 0]]);
  assert.deepEqual(trend!.points.at(-1), { from: week.end, to: week.end, complete: true, ok: 2, ng: 2, ngShare: 0.5 });
  const day = await read({ ...check, period: 'today' });
  assert.equal(day.detail!.row.firstOk.eligible, 3, 'a reopened past success is not eligible again');
  assert.equal((await read({ ...check, period: 'today', timeZone: 'Asia/Tokyo' })).detail!.row.ok, 1);
});

test('statistics weight shares by verdict and keep partial and empty buckets in the selected period', async () => {
  const weekly = await read({ ...check, bucket: 'week' });
  assert.deepEqual(weekly.trend, { bucket: 'week', points: [
    { from: '2026-10-06', to: '2026-10-11', complete: false, ok: 5, ng: 3, ngShare: 3 / 8 },
    { from: week.end, to: week.end, complete: false, ok: 2, ng: 2, ngShare: 1 / 2 },
  ] });
  const monthly = await read({ by: 'deliverable', period: '28d', end: week.end, bucket: 'month' });
  assert.deepEqual(monthly.trend, { bucket: 'month', points: [
    { from: '2026-09-15', to: '2026-09-30', complete: false, ok: 0, ng: 0, ngShare: null },
    { from: '2026-10-01', to: week.end, complete: false, ok: 1, ng: 1, ngShare: 1 / 2 },
  ] });
});

test('rank reusable checks separately from folder totals and put small retry samples last', async () => {
  const list = await read({ by: 'check', sort: 'retries', ...week });
  assert.deepEqual(list.rows.map(r => [r.check, r.firstOk.retries, r.small]), [['K1', 3 / 7, false], ['K2', 1, true]]);
  const partial = list.rows[1]!;
  assert.deepEqual([partial.tokens, partial.missingTokens, partial.firstOk.tokens, partial.firstOk.missingTokens], [1200, 1, null, 1]);
  const folders = await read({ by: 'category', ...week });
  assert.deepEqual(folders.rows.map(r => [r.path, r.items, r.tasks]), [['Interface', 11, 8], ['Navigation', 1, 1], [null, 1, 1]]);
  assert.equal(folders.trend!.points.at(-1)!.ngShare, 1 / 3);
});

test('one verdict can target two versions and two deliverables, while evidence is never judged by association', async () => {
  const by = 'deliverable' as const;
  const list = await read({ by, ...week });
  assert.deepEqual(list.trend!.points.filter(p => p.ok + p.ng > 0),
    [{ from: '2026-10-07', to: '2026-10-07', complete: true, ok: 1, ng: 0, ngShare: 0 }]);
  assert.deepEqual(list.rows.map(r => [r.key, r.ok, r.versions]), [['D1', 1, 2], ['D3', 1, 1]]);
  const form = list.rows[0]!;
  assert.deepEqual([form.changes, form.pathOnly, form.firstOk.retries, form.firstOk.tokens], [1, 1, 1, 700]);
  const all = await read({ by, kind: 'all', ...week, period: '28d' });
  const evidence = all.rows.find(r => r.evidence)!;
  assert.deepEqual([evidence.versions, evidence.changes, evidence.ng, evidence.firstOk.attempts], [1, null, 0, null]);
  assert.equal((await read({ by, kind: 'evidence', ...week })).total, 0);
});

test('the Run divisor includes hidden versions and verdicts, and the source pages retain all links in order', async () => {
  const results = await read({ ...check, records: 'linked' });
  const ok = results.records[0]!;
  assert.equal(ok.kind, 'ok');
  assert.deepEqual(ok.subjects, ['D1@2', 'D1@3', 'D3@1']);
  assert.deepEqual([ok.divisor, ok.runMs, ok.tokens], [4, 30000, 300]);
  const versions = { by: 'deliverable', key: 'D1', records: 'versions', limit: 1, ...week } as const;
  const page = await read(versions);
  const next = await read({ ...versions, cursor: page.cursor! });
  assert.deepEqual([page.records[0], next.records[0]].map(v =>
    v.kind === 'version' && [v.version, v.basedOn, v.changes, v.pathOnly, v.run, v.tokens]),
    [[3, 2, 1, 0, ok.run, 300], [2, 1, 0, 1, ok.run, 300]]);
  assert.equal(next.cursor, null);
});

test('source order and local day boundaries agree for verdicts, creation dates and earlier attempts', async () => {
  const { records } = await read({ ...check, records: 'verdicts' });
  const times = records.map(r => r.at);
  assert.deepEqual(times, [...times].sort().reverse());
  const before = '2026-10-07T14:59:59.999Z', after = '2026-10-07T15:00:00.000Z';
  const local = { period: 'today', timeZone: 'Asia/Tokyo', end: '2026-10-07' } as const;
  const next = { ...local, end: '2026-10-08' };
  const verdicts = async (end: string) => (await read({ ...check, ...local, end, records: 'verdicts' })).records.map(r => r.at);
  assert.equal((await verdicts(local.end))[0], before);
  assert.deepEqual(await verdicts(next.end), [after]);
  const form = { by: 'deliverable', key: 'D1' } as const;
  const old = await read({ ...form, ...local }), today = await read({ ...form, ...next });
  assert.deepEqual([old.detail!.row.versions, old.detail!.row.pathOnly, old.trend!.points[0]!.ngShare], [1, 1, null]);
  assert.deepEqual([today.detail!.row.versions, today.detail!.row.ok, today.detail!.row.firstOk.retries], [1, 1, 1]);
  assert.equal(today.firstDay, '2026-10-05');
});
