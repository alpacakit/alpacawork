import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { stringify } from 'yaml';
import type { AiRow } from '@alpacawork/contract';
import { analysisModelsViewSchema } from '@alpacawork/contract/analysis';
import { ControlStore } from '@alpacawork/db';
import { PlacementCommands } from '@alpacawork/backend/test-dist/control/placement-commands.js';
import { insertDecision } from '@alpacawork/backend/test-dist/control/result-decisions.js';
import { bindUnheldAi } from '@alpacawork/backend/test-dist/runs/ai-fallback.js';
import { holdFor } from '@alpacawork/backend/test-dist/runs/ai-holds.js';
import { TaskRequestService } from '@alpacawork/backend/test-dist/control/task-request.js';
import { readAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { analysisModels } from '@alpacawork/backend/test-dist/models/analysis.js';
import { ModelCatalog, latestCatalog, modelCatalog } from '@alpacawork/backend/test-dist/models/catalog.js';
import { modelWorkArea, resultVerdict } from '@alpacawork/backend/test-dist/models/evidence.js';
import { modelCandidates, modelLadder } from '@alpacawork/backend/test-dist/models/ladder.js';
import { chooseModelRung, consecutiveModelPasses, type StageEvidence } from '@alpacawork/backend/test-dist/models/selection.js';
import { runModelChoices } from '@alpacawork/backend/test-dist/runs/run-view.js';
import { inertFixtureLaunch } from './helpers/agent-stub.ts';
import { request, run } from './helpers/fake-records.ts';
import { taskFlow } from './task-flow.fixture.ts';

const passed = { score: 1, weight: 1 }, redo = { score: 0, weight: 2 };
const human = { kind: 'human' } as const;
const caller = { kind: 'coordinator', source: 'codex', conversation: 'fixture' } as const;
const sender = { kind: 'main', provider: 'codex', conversationId: 'fixture' } as const;
const light = 'gpt-6-luna', strong = 'gpt-6.2-sol';
const catalogEntry = (id: string, price: number) => ({ id, cost: {
  input: price, output: price, cache_read: price, cache_write: price,
}, limit: { context: 100_000, output: 10_000 }, reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high', 'xhigh'] }] });
const source = (price: number) => ({
  anthropic: { id: 'anthropic', models: { 'claude-opus-5-5': catalogEntry('claude-opus-5-5', price) } },
  openai: { id: 'openai', models: { [strong]: catalogEntry(strong, price), [light]: catalogEntry(light, 1) } },
});

test('trial progress counts only consecutive passes on the current rung', () => {
  const pass = { rung: 1, verdict: passed }, anotherRung = { rung: 0, verdict: passed };
  const fix = { rung: 1, verdict: { score: 0.5, weight: 1 } };
  assert.equal(consecutiveModelPasses([pass, pass, fix, pass], 1), 2);
  assert.equal(consecutiveModelPasses([pass, anotherRung, pass], 1), 1);
  assert.equal(consecutiveModelPasses([anotherRung, pass], 1), 0);
  assert.equal(consecutiveModelPasses([], 1), 0);
  assert.equal(consecutiveModelPasses([{ rung: -1, verdict: passed }], -1), 0);
});

test('a stage starts strong and moves down with sufficient recent evidence', () => {
  const rungs = ['strong', 'medium', 'light'];
  const evidence: StageEvidence = { recent: [], pendingTrial: false, verdicts: [] };
  const all = [true, true, true];
  const choose = (next: Partial<StageEvidence> = {}, stage: 'build' | 'review' = 'build', unheld = all) =>
    chooseModelRung(rungs, stage, { ...evidence, ...next }, all, unheld);
  assert.equal(choose().rows[0], 'strong');
  assert.equal(choose({ verdicts: [[], [passed, passed]] }).rows[0], 'strong');
  assert.equal(choose({ verdicts: [[], [passed, passed, redo]] }).rows[0], 'strong');
  const good = [passed, passed, passed];
  assert.equal(choose({ verdicts: [[], good] }).rows[0], 'medium');
  assert.equal(choose({ verdicts: [[], [], good] }).rows[0], 'strong');
  assert.equal(choose({ verdicts: [[], [redo, ...good]] }).rows[0], 'strong');
  assert.equal(choose({ verdicts: [[], good] }, 'review').rows[0], 'strong');
  const recent = Array.from({ length: 9 }, () => ({ rung: 0, verdict: passed }));
  assert.deepEqual(choose({ recent }).rows, ['medium', 'strong', 'light']);
  assert.equal(choose({ recent }).reason, 'trial');
  assert.equal(choose({ recent, pendingTrial: true }).rows[0], 'strong');
  assert.equal(choose({ recent }, 'build', [true, false, true]).rows[0], 'strong');
  assert.equal(choose({}, 'build', [false, true, true]).rows[0], 'medium');
  assert.deepEqual(choose({ recent }, 'review', [false, true, true]).rows, ['medium', 'strong', 'light']);
});

test('the ladder uses one lower effort, then cheaper priced models in configuration order', async t => {
  const fixture = await taskFlow(t);
  const settings = {
    aiStack: [{ agent: 'claude', values: { model: 'opus', effort: 'high' } }],
    agents: {
      claude: {},
      'claude-chrome': { adapter: 'claude' },
      codex: { params: { model: [strong, 'gpt-6.2-astra', light, 'unpriced'] } },
    },
  };
  writeFileSync(join(fixture.root, 'config.yaml'), stringify(settings));
  const read = readAgentsSettings(fixture.root);
  assert.ok(read.ok);
  const config = read.config;
  const candidates = fixture.store(store => modelCandidates(fixture.root, store.connection, config));
  const models = [
    ['anthropic/claude-opus-5-5', 5], ['anthropic/claude-fable-5-2', 15], ['anthropic/claude-sonnet-5-5', 2],
    [`openai/${strong}`, 2], ['openai/gpt-6.2-astra', 9], [`openai/${light}`, 1],
  ].map(([id, price]) => ({ id: String(id), cost: catalogEntry(String(id), Number(price)).cost,
    efforts: ['high', 'xhigh', 'medium', 'low'] }));
  const { ladder } = modelLadder(config, candidates, models);
  assert.deepEqual(ladder.map(({ agent, values: { model, effort } }) => [agent, model, effort]), [
    ['claude', 'opus', 'high'], ['claude', 'opus', 'medium'], ['claude', 'sonnet', 'high'],
    ['codex', strong, 'high'], ['codex', light, 'high'],
  ]);
  const differentStart = { ...config, aiStack: [{ agent: 'claude', values: { model: 'fable', effort: 'xhigh' } }] };
  const differentCandidates = fixture.store(store => modelCandidates(fixture.root, store.connection, differentStart));
  assert.deepEqual(modelLadder(differentStart, differentCandidates, models).ladder.slice(0, 2)
    .map(rung => [rung.values.model, rung.effort]), [['fable', 'xhigh'], ['fable', 'high']]);
});

test('the catalog retains the last validated content, including when an older version returns', async t => {
  const fixture = await taskFlow(t);
  let now = Date.parse('2026-01-01T00:00:00Z');
  const responses = [
    Response.json(source(2), { headers: { ETag: 'a' } }),
    new Response(null, { status: 304 }),
    Response.json({ anthropic: { models: {} } }),
    new Response(null, { status: 503 }),
    Response.json(source(3), { headers: { ETag: 'b' } }),
    Response.json(source(2), { headers: { ETag: 'a' } }),
  ];
  const requests: Array<string | null> = [];
  const control = new ControlStore(fixture.root);
  t.after(() => control.close());
  const monitor = new ModelCatalog(action => control.write(action), async (_url, init) => {
    requests.push(new Headers(init?.headers).get('If-None-Match'));
    return responses.shift()!;
  }, () => now);
  const latest = () => control.read(db => latestCatalog(db));
  const check = async (enabled = true) => {
    monitor.check(enabled, latest(), [`openai/${strong}`]);
    await monitor.settled();
  };
  await check(false);
  assert.equal(requests.length, 0);
  await check();
  assert.equal(latest()?.version, 1);
  const sixHours = 6 * 60 * 60_000;
  now += sixHours - 1;
  await check();
  assert.equal(requests.length, 1);
  now++;
  await check();
  assert.equal(latest()?.version, 1);
  now += sixHours;
  await check();
  assert.equal(latest()?.version, 1);
  assert.ok(monitor.status().failure);
  now += 15 * 60_000 - 1;
  await check();
  assert.equal(requests.length, 3);
  now++;
  await check();
  assert.equal(latest()?.version, 1);
  assert.equal(monitor.status().failure, 'HTTP 503');
  now += 15 * 60_000;
  await check();
  assert.equal(latest()?.version, 2);
  now += sixHours;
  await check();
  assert.equal(latest()?.version, 3);
  assert.equal(latest()?.models[0]?.cost?.input, 2);
  assert.deepEqual(requests, [null, 'a', 'a', 'a', 'a', 'b']);
});

test('results unrelated to model quality are omitted and user redos count twice', () => {
  for (const cause of ['unclear_request', 'premise_changed', 'external']) {
    assert.equal(resultVerdict('redo', cause, 'user'), null);
  }
  assert.equal(resultVerdict('continue', null, 'user'), null);
  assert.deepEqual(resultVerdict('fix', 'misread', 'agent'), { score: 0.5, weight: 1 });
  assert.deepEqual(resultVerdict('redo', 'shortfall', 'user'), redo);
  assert.equal(modelWorkArea(['apps/web/view.tsx', 'app.ts', 'theme.css']), 'ui');
  assert.equal(modelWorkArea(['packages/db/migrations/plan.ts']), 'data');
  assert.equal(modelWorkArea(['docs/guide.txt']), 'docs');
  assert.equal(modelWorkArea(['.github/workflows/build.yaml']), 'ops');
  assert.equal(modelWorkArea(['src/main.ts']), 'logic');
  assert.equal(modelWorkArea([]), 'other');
});

test('a continuation inherits its model choice until a new conversation starts, and a fallback Run does not show it', () => {
  const modelChoice = { stage: 'build', selection: { reason: 'trial', model: 'anthropic/claude-opus-5-5',
    effort: 'medium', evidence: { count: 0, rate: null } } } as const;
  const placement = 'PL1', task = 'T1';
  const make = (id: string, resumes: string | null, effort = 'medium') =>
    run(id, task, placement, { resumes, launch: inertFixtureLaunch('claude', { model: 'opus', effort }) });
  const runs = [make('R1', null), make('R2', 'R1', 'high'), make('R3', 'R2'), make('R4', null), make('R5', 'R4')];
  const requests = runs.map(r => request(r.requestId, task, placement, { mode: r.resumes ? 'continue' : 'new',
    ...(r.id === 'R1' ? { modelChoice } : {}) }));
  assert.deepEqual([...runModelChoices(runs, requests)], [['R1', modelChoice], ['R3', modelChoice]]);
});

test('a nested project summary uses its root evidence and an unknown project has no summary', async t => {
  const f = await taskFlow(t);
  const all = analysisModels(f.root, { summary: 'all' }, null);
  assert.equal(all.projects.length, 1);
  assert.notEqual(all.projects[0]!.project, f.project);
  assert.deepEqual(analysisModels(f.root, { summary: f.project }, null), all);
  assert.deepEqual(analysisModels(f.root, { summary: f.project }, f.project), all);
  assert.throws(() => analysisModels(f.root, { summary: 'P999' }, null), { code: 'not_found' });
});

test('admission keeps named choices and learns only from the first result of an automatic job', async t => {
  const f = await taskFlow(t);
  const settings = {
    automaticModelSelection: false,
    agents: { test: { adapter: 'claude', command: '/usr/bin/false', params: {
      model: ['anthropic/claude-opus-5-5', `openai/${light}`], effort: ['high', 'medium', 'low', 'xhigh'],
    } } },
  };
  const config = (aiStack?: AiRow[]) => writeFileSync(join(f.root, 'config.yaml'), stringify({ ...settings, aiStack }));
  config();
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(source(3)));
  const service = new TaskRequestService(f.root);
  const task = async (named?: string, values?: Parameters<typeof f.plan>[1]) => {
    const id = await f.plan('Synthetic model work', { userRequested: true, ...values });
    const response = await new PlacementCommands(f.root).placeNewResponsible({ taskId: id, profileKey: named,
      expectedTaskHash: (await f.get(id)).hash }, human);
    return { id, placementId: response.placement.id };
  };
  const ask = async (target: Awaited<ReturnType<typeof task>>,
    choices: Partial<Parameters<TaskRequestService['request']>[0]> = {}) => {
    const id = randomUUID(), hash = (await f.get(target.id)).hash;
    const { outcome } = await service.request({ task: target.id, opId: id, body: 'Write a small change.',
      expectedTaskHash: hash, expectedPlacementRevision: 1, ...choices }, sender, caller);
    assert.equal(outcome.kind, 'request_accepted');
    return { ...target, runId: outcome.request.runId };
  };
  const stage = { stage: 'build' } as const;
  const unnamed = await task();
  await assert.rejects(ask(unnamed), { code: 'invalid_input', reason: { kind: 'request_stage_required' } });
  const off = await ask(unnamed, stage);
  assert.equal(f.run(off).launch.values.effort, 'high');
  f.start(off);
  await f.report(off, 'done');
  f.end(off);
  await f.confirm(off.id, off.runId);
  const disabled = analysisModels(f.root, {}, null).projects[0]!.stages.find(row => row.stage === 'build')!;
  assert.equal(disabled.jobs, 1);
  assert.deepEqual(disabled.rungs[0]?.evidence, { count: 1, results: 1, rate: 1 });
  assert.equal(fetch.mock.callCount(), 0);

  settings.automaticModelSelection = true;
  config();
  const uncached = await ask(await task(), stage);
  assert.equal(f.run(uncached).launch.values.effort, 'high');
  await modelCatalog(f.root).settled();
  assert.equal(fetch.mock.callCount(), 1);

  const named = await ask(await task('test'));
  assert.equal(f.run(named).launch.values.effort, 'high');
  const stack: AiRow[] = [{ agent: 'test', values: { model: 'anthropic/claude-opus-5-5', effort: 'low' } }];
  assert.equal(f.run(await ask(await task(), { selected: { effort: 'low' }, placedAs: 'policy' })).launch.values.effort, 'low');
  assert.equal(f.run(await ask(await task(), { aiStack: stack, placedAs: 'policy' })).launch.values.effort, 'low');

  const build = async () => {
    const next = await ask(await task(), stage);
    f.start(next);
    const report = await f.report(next, 'done');
    f.end(next);
    return { next, log: report.outcome.opId };
  };
  const offered = await ask(await task(undefined, { values: { decide: [{ decide_kind: 'accept', decide_question: 'Use this result?' }] } }), stage);
  f.start(offered);
  const question = await f.ask(offered, 'user');
  f.end(offered);
  await service.answer({ task: offered.id, question, opId: randomUUID(), decision: 'adopted', body: 'Use the result.' }, human, human);
  const { next: implicitlyAccepted, log: implicitLog } = await build();
  f.store(store => store.write(tx => insertDecision(store.connection, {
    id: randomUUID(), task: implicitlyAccepted.id, source: randomUUID(), at: new Date().toISOString(),
    origin: 'own_done', actor: 'coordinator', actorTask: null, actorPlacement: null, actorRun: null, actorContext: null,
    subjectRequest: tx.get(implicitlyAccepted.runId)!.requestId, subjectRun: implicitlyAccepted.runId, subjectLog: implicitLog,
    question: null, taken: { code: 'adopted', cause: null, aspects: [] },
  })));
  for (let index = 0; index < 7; index++) {
    const { next } = await build();
    assert.equal(f.run(next).launch.values.effort, 'high');
    await f.confirm(next.id, next.runId);
  }
  const unrelated = (await f.commands.create({ kind: 'project', color: '#39659b', parentId: null, userRequested: null,
    tasks: [{ title: 'Unrelated project' }] })).tasks[0]!;
  const foreign = await ask(await task(undefined, { parentId: unrelated.id }), stage);
  assert.equal(f.run(foreign).launch.values.effort, 'high');
  const parallel = await ask(await task(), stage);
  assert.equal(f.run(parallel).launch.values.effort, 'medium');
  const heldBack = await ask(await task(), stage);
  assert.equal(f.run(heldBack).launch.values.effort, 'high');
  const trial = parallel;
  f.start(trial);
  const log = (await f.report(trial, 'done')).outcome.opId;
  f.end(trial);
  assert.equal(f.run(trial).launch.values.effort, 'medium');
  await assert.rejects(ask(trial, stage), { code: 'invalid_input' });
  const following = await ask(trial, { decision: 'fix', cause: 'shortfall' });
  assert.equal(f.run(following).launch.values.effort, 'medium');
  assert.equal(f.run(following).resumes, trial.runId);
  f.start(following);
  await f.report(following, 'done');
  f.end(following);
  await f.confirm(following.id, following.runId);
  const first = f.run(trial);
  f.store(store => store.write(() => insertDecision(store.connection, {
    id: randomUUID(), task: trial.id, source: randomUUID(), at: new Date().toISOString(),
    origin: 'standalone', actor: 'user', actorTask: null, actorPlacement: null, actorRun: null, actorContext: null,
    subjectRequest: first.requestId, subjectRun: first.id, subjectLog: log, question: null,
    taken: { code: 'redo', cause: 'shortfall', aspects: [] },
  })));
  const fallback = await ask(await task(), { stage: 'fix' });
  const saved = readAgentsSettings(f.root);
  assert.ok(saved.ok);
  f.store(store => store.write(tx => {
    const run = tx.get(fallback.runId)!;
    const hold = holdFor({ agent: run.agent, values: run.launch.values }, { cause: 'model_limit' }, Infinity);
    assert.equal(bindUnheldAi(store, tx, saved.config, run, [hold]).launch.values.model, `openai/${light}`);
  }));
  f.start(fallback);
  await f.report(fallback, 'done');
  f.end(fallback);
  await f.confirm(fallback.id, fallback.runId);

  const view = analysisModelsViewSchema.parse(analysisModels(f.root, { history: true }, f.project));
  assert.equal(view.projects.length, 1);
  assert.notEqual(view.projects[0]!.project, f.project);
  const { stages } = view.projects[0]!;
  const fix = stages.find(row => row.stage === 'fix')!;
  assert.equal(fix.jobs, 1);
  assert.ok(fix.rungs.every(rung => rung.evidence.count === 0));
  const row = stages.find(row => row.stage === 'build')!;
  assert.deepEqual(row.startingPoint, { count: 9, results: 9, rate: 1 });
  assert.deepEqual(row.rungs.find(rung => rung.effort === 'medium'), {
    model: 'anthropic/claude-opus-5-5', effort: 'medium', inLadder: true, evidence: { count: 2, results: 1, rate: 0 },
  });
  assert.equal(row.redos, 1);
  assert.equal(row.fixes, 1);
  assert.equal(row.acceptedJobs, 10);

  const write = { stage: 'write' } as const;
  const acceptWrite = async () => {
    const job = await ask(await task(), write);
    assert.equal(f.run(job).launch.values.effort, 'high');
    f.start(job);
    await f.report(job, 'done');
    f.end(job);
    await f.confirm(job.id, job.runId);
  };
  for (let index = 0; index < 9; index++) await acceptWrite();
  const openTrial = await ask(await task(), write);
  assert.equal(f.run(openTrial).launch.values.effort, 'medium');
  f.start(openTrial);
  await f.report(openTrial, 'done');
  f.end(openTrial);
  for (let index = 0; index < 9; index++) await acceptWrite();
  const blocked = await ask(await task(), write);
  assert.equal(f.run(blocked).launch.values.effort, 'high');

  const laterResult = await ask(openTrial, { decision: 'continue' });
  f.start(laterResult);
  await f.report(laterResult, 'done');
  f.end(laterResult);
  await f.confirm(laterResult.id, laterResult.runId);
  const afterSettlement = await ask(await task(), write);
  assert.equal(f.run(afterSettlement).launch.values.effort, 'medium');
  await f.person(afterSettlement.id, 'stopped');
  const writeView = analysisModels(f.root, {}, f.project).projects[0]!.stages.find(item => item.stage === 'write')!;
  assert.equal(writeView.pending, 1); // Only the queued baseline request remains open.
  assert.equal(writeView.rungs.find(rung => rung.effort === 'medium')?.evidence.count, 0);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 31 * 86_400_000 });
  const aged = analysisModels(f.root, {}, f.project).projects[0]!.stages.find(item => item.stage === 'build')!;
  assert.deepEqual(aged.startingPoint, { count: 8, results: 8, rate: 1 });
  assert.equal(aged.jobs, row.jobs);
  t.mock.timers.reset();

  await t.test('a proven lower rung survives when its intermediate rung has only older verdicts', async sub => {
    const design = { stage: 'design' } as const;
    const middle = { model: 'anthropic/claude-opus-5-5', effort: 'medium' };
    const lower = { model: `openai/${light}`, effort: 'high' };
    sub.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const acceptThree = async (values: AiRow['values']) => {
      config([{ agent: 'test', values }]);
      for (let index = 0; index < 3; index++) {
        const job = await ask(await task(), design);
        const { model, effort } = f.run(job).launch.values;
        assert.deepEqual({ model, effort }, values);
        f.start(job);
        await f.report(job, 'done');
        f.end(job);
        sub.mock.timers.tick(1);
        await f.confirm(job.id, job.runId);
      }
    };
    const current = () => analysisModels(f.root, {}, f.project).projects[0]!.stages.find(item => item.stage === 'design')!.current;

    await acceptThree(middle);
    sub.mock.timers.tick(24 * 86_400_000);
    await acceptThree(lower);
    config();
    assert.deepEqual(current(), lower);

    sub.mock.timers.tick(8 * 86_400_000);
    assert.deepEqual(current(), lower);
    const { model, effort } = f.run(await ask(await task(), design)).launch.values;
    assert.deepEqual({ model, effort }, lower);
  });

  f.store(store => store.write(() => store.connection.prepare("UPDATE model_catalog_versions SET models='[{}]'").run()));
  const warning = t.mock.method(console, 'warn', () => {});
  const error = await ask(await task(), { stage: 'research' });
  const errorRun = f.run(error);
  assert.equal(errorRun.launch.values.effort, 'high');
  assert.ok(warning.mock.callCount() > 0);
  const reason = f.store(store => store.connection.prepare("SELECT json_extract(model_selection,'$.reason') AS reason FROM requests WHERE id=?")
    .get(errorRun.requestId)?.reason);
  assert.equal(reason, 'error');
});
