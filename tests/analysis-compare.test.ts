import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { ModelRuleVersion } from '@alpacawork/contract';
import { costTag, qualityTag, workSize } from '@alpacawork/backend/test-dist/analysis/comparison.js';
import { runCost, totalCost } from '@alpacawork/backend/test-dist/analysis/run-cost.js';
import { modelCosts } from '@alpacawork/backend/test-dist/analysis/cost-metrics.js';
import { taskCosts } from '@alpacawork/backend/test-dist/analysis/task-rows.js';
import { comparedUnits, makerRuns, RunFigures, type RunReading } from '@alpacawork/backend/test-dist/analysis/compared-work.js';
import { byCheck, byMaker, byReviewer, reviewVerdicts, selectWork } from '@alpacawork/backend/test-dist/analysis/compare-views.js';
import { ruleDetail, ruleRows } from '@alpacawork/backend/test-dist/analysis/compare-rules.js';
import { acceptedDimensionKeys } from '@alpacawork/backend/test-dist/analysis/dimension-metrics.js';
import { sizeMedians } from '@alpacawork/backend/test-dist/analysis/comparison.js';
import type { FactLaunch, AnalysisFacts, Unit } from '@alpacawork/backend/test-dist/analysis/facts.js';
import type { AcceptedUnit } from '@alpacawork/backend/test-dist/analysis/accepted-selection.js';
import { savedSkills } from '@alpacawork/backend/test-dist/analysis/run-skills.js';
import { TALLY_VERSION } from '@alpacawork/backend/test-dist/agents/adapters/tally.js';
import { Slices } from '@alpacawork/backend/test-dist/analysis/slices.js';

const rates = { input: 10, output: 100, cacheRead: 1, cacheWrite: 20 };
/** A Run whose output of 10,000 tokens costs one dollar. */
const run = (id: string, started: number, fields: Record<string, unknown> = {}, dollars = 1) => ({
  id, task: 'T1', role: 'member', agent: 'claude', provider: 'claude', model: 'maker', effort: 'high', requestId: null, started, ended: started + 1,
  live: false, tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: dollars * 10_000 }, ...fields,
}) as unknown as FactLaunch;
const figuresOf = (over: Partial<RunReading> = {}) =>
  new RunFigures({ models: new Map(), ratesOf: () => rates, skillsOf: () => [], verdictsBy: new Map(), ...over });

const verdict = (at: number, ok: boolean, by: string | null = null) => ({ at, ok, run: by });
const check = (key: string, judged: ReturnType<typeof verdict>[], how = 'review') =>
  ({ key, label: key, category: 'Build/Code', how, excluded: false, judged, withNote: 0 });
const accepted = (id: string, launches: FactLaunch[], at = 1_000) => ({ at, day: '2026-12-20', unit: {
  node: { id, title: id }, taskIds: [id], launches, log: [], ownQuestions: [], childQuestions: [],
  outcome: { requestedAt: new Date(0).toISOString(), finishedAt: new Date(at).toISOString(), acceptance: 'withoutChoiceOrCorrection' },
} }) as unknown as AcceptedUnit & { day: string };
const factsOf = (checks: Record<string, ReturnType<typeof check>[]>) =>
  ({ process: new Map(Object.entries(checks).map(([task, list]) => [task, { checks: list }])) }) as unknown as AnalysisFacts;

test('a difference is claimed only with 10 on each side, and costs are compared within one size of work', () => {
  assert.equal(qualityTag({ good: 9, count: 9 }, { good: 0, count: 40 }), 'few');
  assert.equal(qualityTag({ good: 8, count: 10 }, { good: 7, count: 10 }), 'unclear');
  assert.equal(qualityTag({ good: 10, count: 40 }, { good: 35, count: 40 }), 'better');
  const work = (size: 'small' | 'large', costs: number[]) => costs.map(cost => ({ size, cost }));
  const cheap = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], dear = cheap.map(cost => cost * 100);
  // The other side only did more of the large work, each piece at the usual cost of its size.
  assert.equal(costTag([...work('small', [...cheap, ...cheap]), ...work('large', dear)], [...work('small', cheap), ...work('large', [...dear, ...dear])]), 'unclear');
  assert.equal(costTag(work('small', cheap), work('small', cheap.map(cost => cost + 20))), 'higher');
  assert.equal(costTag(work('small', cheap), work('large', dear)), 'few');
  assert.deepEqual([5, 6, 14, 15].map(workSize), ['small', 'medium', 'medium', 'large']);
});

test('a Run that used no tokens is free, and one with no price leaves the whole unpriced', () => {
  const unpriced = run('R1', 0), idle = run('R2', 0, { tokens: null });
  assert.equal(runCost(unpriced, new Map(), () => null), null);
  assert.equal(runCost(idle, new Map(), () => null), 0);
  assert.equal(runCost(run('R3', 0, { tokens: { input: 1e6, cacheRead: 1e6, cacheWrite: 1e6, output: 1e6 } }), new Map(), () => rates), 131);
  assert.equal(totalCost([1, null, 2]), null);
});

test('a task in a list of the Runs of some days costs what those Runs did, and in any other list all of its Runs', () => {
  const tokens = { input: 1e6, cacheRead: 0, cacheWrite: 0, output: 0 }, before = run('R1', 0, { tokens }), within = run('R2', 10, { tokens });
  const unit = { launches: [before, within], outcome: { requestedAt: new Date(0).toISOString(), acceptedAt: null } } as unknown as Unit;
  const costOf = taskCosts(() => rates, new Map(), 20), one = runCost(within, new Map(), () => rates)!;
  assert.deepEqual([costOf({ unit, runs: [within] }), costOf({ unit })], [one, one * 2]);
});

test('work belongs to the model that wrote the most outside reviews, and one fix is shared by the checks it fixed', async () => {
  const runs = [run('R1', 1, { model: 'small-part' }), run('R2', 2, {}, 2), run('R3', 10, { model: 'reviewer' }, 9), run('R4', 20, {}, 6),
    run('R5', 30, { model: 'reviewer' }, 2)];
  const figures = figuresOf({ verdictsBy: new Map([['R3', 2], ['R5', 2]]) });
  const units = await comparedUnits([accepted('T1', runs)], factsOf({ T1: [
    check('K1', [verdict(11, false, 'R3'), verdict(31, true, 'R5')]), check('K2', [verdict(11, false, 'R3'), verdict(31, true, 'R5')]),
    check('K3', [verdict(11, true, 'R3')]),
  ] }), figures, new Slices());
  const [unit] = units;
  assert.equal(unit!.maker, 'maker(high)');
  // The breakdown by model counts the task under the same Run's model.
  const makers = (made: readonly FactLaunch[]) => makerRuns(made, figures.judges, new Map());
  assert.deepEqual(acceptedDimensionKeys('model', accepted('T1', runs), makers, launch => [{ key: launch.model!, label: launch.model! }]).map(({ key }) => key), ['maker']);
  assert.equal(unit!.cost, 20);
  assert.deepEqual(unit!.items.map(item => [item.key, item.good, item.rework]), [['K1', false, 4], ['K2', false, 4], ['K3', true, 0]]);
  assert.equal(byCheck(units.flatMap(each => each.items), [], [], 'rework')[0]!.rework.total, 4);
  // Under one check, the model that made what was judged first is compared.
  const work = selectWork(units, { by: 'model', check: 'K1' });
  assert.deepEqual(byMaker(work, new Map([['T1', unit!]]), figures, sizeMedians(units), null, { check: 'K1' }, null).rows
    .map(row => [row.key, row.count, row.good, row.cost, row.tokens]), [['maker(high)', 1, 0, 20, 200_000]]);
});

test('the breakdown by model adds up by role in money and in tokens, a review by the maker\'s model among the reviews', async () => {
  const runs = [run('R1', 1, { role: 'owner' }), run('R2', 2, {}, 2), run('R3', 3, {}, 3), run('R4', 4, { provider: 'unpriced' }, 9)];
  const figures = figuresOf({ verdictsBy: new Map([['R1', 1], ['R3', 1]]), ratesOf: ({ provider }) => provider === 'unpriced' ? null : rates });
  const head = { period: { from: '2026-12-20', to: '2026-12-20' } } as Parameters<typeof modelCosts>[0];
  const { models: [model], total, unpriced } = await modelCosts(head, runs.map(each => ({ day: '2026-12-20', root: 'T1', run: each })), figures, id => id, new Slices());
  const spent = (cost: number) => ({ cost, tokens: cost * 10_000 });
  assert.deepEqual([model!.roles, model!.total, total, unpriced], [{ owner: spent(1), worker: spent(2), reviewer: spent(3) }, spent(6), spent(6), 1]);
});

test('a reviewer\'s OK counts as overturned only when a later review of the same item gave NG', async () => {
  const runs = [run('R1', 1), run('R2', 10, { model: 'first' }), run('R3', 20, { model: 'second' }), run('R9', 30, { role: 'owner' })];
  const figures = figuresOf({ verdictsBy: new Map([['R2', 3], ['R3', 1], ['R9', 1]]) });
  const units = await comparedUnits([accepted('T1', runs)], factsOf({ T1: [
    check('K1', [verdict(11, true, 'R2'), verdict(21, false, 'R3')]),
    check('K2', [verdict(11, true, 'R2'), verdict(31, false, 'R9')]),
    check('K3', [verdict(11, false, 'R2')], 'self'),
  ] }), figures, new Slices());
  const rows = byReviewer([...reviewVerdicts(units.flatMap(unit => unit.items), new Map([['T1', units[0]!]]), figures)], figures);
  assert.deepEqual(rows.map(({ key, verdicts, ok, rechecked, recheckedByAnother, recheckedNg }) => ({ key, verdicts, ok, rechecked, recheckedByAnother, recheckedNg })), [
    { key: 'first(high)', verdicts: 2, ok: 2, rechecked: 1, recheckedByAnother: 1, recheckedNg: 1 },
    { key: 'second(high)', verdicts: 1, ok: 0, rechecked: 0, recheckedByAnother: 0, recheckedNg: 0 },
  ]);
});

test('a rule is judged by the Runs it chose the AI for since it last changed, and names the model its alias last meant', () => {
  const version = { key: { kind: 'order', project: 'P2', coordinator: false, work: 'W1', target: null }, createdAt: new Date(100).toISOString(),
    content: { prefix: [{ agent: 'claude', values: { model: 'opus', effort: 'medium' } }], exclude: [], preferTo: [] } } as unknown as ModelRuleVersion;
  const of = (id: string, started: number, model: string, fields: object) => ({ run: run(id, started, { model, effort: 'medium' }), selected: 'opus',
    model: `${model}(medium)`, named: false, later: started >= 100, decision: null, ...fields });
  const [row] = ruleRows([{ key: 'W1@P2', work: 'W1', version, runs: [of('R1', 50, 'opus-old', { decision: 'fix' }),
    of('R2', 150, 'opus-new', { decision: 'adopted' }), of('R3', 160, 'opus-new', { decision: 'redo' }), of('R5', 180, 'opus', {}), of('R4', 170, 'other', { selected: 'other', named: true })] }],
  // The latest Run has not reported its model yet, so what it asked for says nothing of the alias.
  { versions: [version], figures: figuresOf({ models: new Map([['R1', 'opus-old'], ['R2', 'opus-new'], ['R3', 'opus-new']]) }) } as unknown as Parameters<typeof ruleRows>[1]);
  assert.deepEqual([row!.order, row!.runs, row!.decided, row!.adopted, row!.named, row!.before], [['opus-new(medium)'], 3, 2, 1, 1, 1]);
});

test('a rule that asks for reviews shows no share of replies taken, not even for a model whose Runs judged nothing', () => {
  const of = (id: string, model: string) => ({ run: run(id, 1, { model }), selected: model, model: `${model}(high)`, named: false, later: true, decision: 'adopted' });
  const detail = ruleDetail({ key: 'W1@P2', work: 'W1', version: null, runs: [of('R1', 'judge'), of('R2', 'judge'), of('R3', 'idle')] } as unknown as Parameters<typeof ruleDetail>[0],
    figuresOf({ verdictsBy: new Map([['R1', 2], ['R2', 2]]) }), task => task);
  assert.deepEqual(detail.after.map(row => [row.model, row.adopted]), [['judge(high)', null], ['idle(high)', null]]);
});

test('the skills a Run read come from the saved index, so they are whole before the tallies are collected again', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE analysis_run_skills(run_id INTEGER PRIMARY KEY,parser_version INTEGER,state TEXT,names TEXT)');
  const save = db.prepare('INSERT INTO analysis_run_skills VALUES(?,?,?,?)');
  save.run(1, TALLY_VERSION, 'complete', '["review"]');
  save.run(2, TALLY_VERSION, 'complete', '[]');
  save.run(3, TALLY_VERSION, 'unsupported', '[]');
  const figures = figuresOf({ skillsOf: savedSkills(db) });
  assert.deepEqual(figures.skills([run('R1', 0), run('R2', 1)]), { skills: new Set(['review']), skillsKnown: true });
  for (const untold of ['R3', 'R4']) assert.equal(figures.skills([run('R1', 0), run(untold, 1)]).skillsKnown, false);
});
