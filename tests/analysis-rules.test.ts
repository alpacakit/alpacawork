import { judged } from './helpers/result-decisions.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TaskLog } from '@alpacawork/raw/task-log-schema';
import { analysisChartStart, analysisListInput, analysisTasksInput, analysisUsageInput } from '@alpacawork/contract/analysis';
import { buckets, calendar, makeHead } from '@alpacawork/backend/test-dist/analysis/calendar.js';
import { modelRun, clocks, conversationKey, firstLaunch, lastEndedAt, laterHistoryOf, laterInstructionsFrom, launchOf, prLinks, reviewRounds, shareOf, summarizeTaskLog, taskOutcome, taskOutcomeFromHistories, unitMarks, userJudgments, userQuestions, userWaits,
  type RunEvidence } from '@alpacawork/backend/test-dist/analysis/rules.js';
import { runUsageMs } from '@alpacawork/contract';
import { coreMetrics } from '@alpacawork/backend/test-dist/analysis/core-metrics.js';
import { acceptedTaskDrilldown } from '@alpacawork/backend/test-dist/analysis/drilldown.js';
import { reworkMetrics } from '@alpacawork/backend/test-dist/analysis/rework-metrics.js';
import { weeksOf } from '@alpacawork/backend/test-dist/analysis/compare-views.js';
import { perTaskTrend } from '@alpacawork/backend/test-dist/analysis/per-task-trend.js';
import { trendDays } from '@alpacawork/backend/test-dist/analysis/trend-days.js';
import { outputSpeed, usageTotals } from '@alpacawork/backend/test-dist/analysis/usage-totals.js';
import { Slices } from '@alpacawork/backend/test-dist/analysis/slices.js';
import type { FactLaunch } from '@alpacawork/backend/test-dist/analysis/facts.js';
import type { RunFigures } from '@alpacawork/backend/test-dist/analysis/compared-work.js';
import { orderTasks, type ListedTask } from '@alpacawork/backend/test-dist/analysis/task-rows.js';
import { emitToolEnd, emitToolStart } from '../apps/agent-cli/test-dist/tool-activity.js';
import { TallyParser } from '@alpacawork/backend/test-dist/agents/adapters/tally.js';
import { DailyUsage, warmAnalysisWhenIdle } from '@alpacawork/backend/test-dist/analysis/reads.js';
import { waitAge, waitAt } from '@alpacawork/backend/test-dist/analysis/waiting.js';
import { splitWaits } from '@alpacawork/backend/test-dist/analysis/presence.js';
import { CluesSum, waitsOfResult } from '@alpacawork/backend/test-dist/analysis/clues.js';
import { recordedVerdicts } from '@alpacawork/backend/test-dist/control/recorded-verdicts.js';
import { assembleUnitFacts, taskWaste, unitParts, unitSummary, type AnalysisFacts, type TaskNode } from '@alpacawork/backend/test-dist/analysis/facts.js';

/** One unit's facts made from its Tasks' histories, by the same three steps the reads take. */
function unitFacts(node: TaskNode, ids: string[], histories: Parameters<typeof unitParts>[2],
  deliverablePrs: Parameters<typeof unitParts>[3], firstOwner: Parameters<typeof modelRun>[0] | null,
  launches: Parameters<typeof assembleUnitFacts>[4], waste: Parameters<typeof assembleUnitFacts>[5], memberIds: Parameters<typeof unitSummary>[3]) {
  const history = unitParts(node.id, ids, histories, deliverablePrs);
  const summary = unitSummary(node, history, firstOwner && modelRun(firstOwner), memberIds);
  return assembleUnitFacts(node, ids, history.parts, summary, launches, waste);
}

const epoch = Date.parse('2026-03-08T05:00:00Z');
const stamp = (offset: number) => new Date(epoch + offset).toISOString();

test('a check has a week to be read against even when the period is one week, and never more than the period holds beyond that', () => {
  assert.deepEqual(weeksOf({ from: '2026-12-20', to: '2026-12-26' }),
    [{ from: '2026-12-13', to: '2026-12-19' }, { from: '2026-12-20', to: '2026-12-26' }]);
  assert.equal(weeksOf({ from: '2026-11-29', to: '2026-12-26' }).length, 4);
});

test('what one task takes has a week and a month to be read against, and a large task weighs no more than a small one', () => {
  const period = { from: '2026-12-20', to: '2026-12-26' };
  assert.deepEqual((['day', 'week', 'month'] as const).map(bucket => trendDays({ period, firstDay: '2026-12-01' }, bucket).map(({ from, to, complete }) => [from, to, complete]).slice(-2)), [
    [['2026-12-25', '2026-12-25', true], ['2026-12-26', '2026-12-26', true]],
    [['2026-12-13', '2026-12-19', true], ['2026-12-20', '2026-12-26', true]],
    [['2026-11-01', '2026-11-30', false], ['2026-12-01', '2026-12-26', false]],
  ]);
  const task = (cost: number | null, shares: Record<string, number>, aiMs: number, good = true) =>
    ({ good, cost, aiMs, tokens: aiMs * 10, shares: cost ? new Map(Object.entries(shares)) : null });
  const head = makeHead(null, 'UTC', period.to, '2026-12-01', period);
  const { models, day, week } = perTaskTrend(head, new Map([
    ['2026-12-19', [task(4, { small: 1 }, 5)]],
    ['2026-12-20', [task(100, { large: 1 }, 1), task(1, { small: 1 }, 2, false)]],
    ['2026-12-26', [task(3, { small: 0.5, large: 0.5 }, 3), task(null, {}, 40)]],
  ]));
  assert.deepEqual(week.map(({ cost, aiMs, accepted, withoutCorrection }) => [cost, aiMs, accepted, withoutCorrection]),
    [[4, 5, 1, 1], [3, 2.5, 4, 3]]);
  assert.deepEqual([day.at(-1), day.length], [{ ...week[1]! }, 7], 'a day stands for the seven days to it');
  assert.deepEqual(models.map((model, at) => [model, week[1]!.models![at]]).sort(), [['large', 0.5], ['small', 0.5]]);
});

test('the totals of every Run reach back past the period, and only the Runs with recorded tokens count for the speed', async () => {
  const head = makeHead(null, 'UTC', '2026-12-26', '2026-11-10', { from: '2026-12-25', to: '2026-12-26' });
  const at = (day: string, minutes: number, output: number | null, live = false) => ({ day, run: { id: `${day}/${minutes}`, started: Date.parse(day),
    ended: live ? null : Date.parse(day) + minutes * 60_000, live, tokens: output === null ? null : { input: 1, cacheRead: 2, cacheWrite: 3, output } } as unknown as FactLaunch });
  const launches = [at('2026-11-10', 5, 10), at('2026-12-18', 7, 20), at('2026-12-25', 10, 40), at('2026-12-26', 20, null), at('2026-12-26', 0, null, true)];
  const { day, week, month } = await usageTotals(head, launches, { cost: (run: FactLaunch) => run.id.startsWith('2026-12-18') ? null : run.tokens ? run.tokens.output / 10 : 0 } as RunFigures,
    Date.parse('2026-12-26') + 30 * 60_000, new Slices());
  const told = (points: typeof day) => points.map(({ cost, runMs, tokens, output, outputMs }) => [cost, runMs / 60_000, tokens, output, outputMs / 60_000]);
  assert.deepEqual(told(day), [[4, 10, 46, 40, 10], [null, 50, 0, 0, 0]]);
  assert.deepEqual(told(week), [[null, 7, 26, 20, 7], [4, 60, 46, 40, 10]]);
  assert.deepEqual(told(month), [[1, 5, 16, 10, 5], [4, 67, 72, 60, 17]]);
  assert.deepEqual(month.map(({ unpriced, unrecorded }) => [unpriced, unrecorded]), [[0, 0], [1, 1]]);
  assert.equal(outputSpeed(launches.slice(2).map(({ run }) => run), Date.parse('2026-12-26') + 30 * 60_000), 40 / 600);
  assert.equal(outputSpeed([launches[3]!.run], 0), null);
});

test('wasted usage follows current task states up to the project and a stop takes priority', () => {
  const nodes = new Map<string, Pick<TaskNode, 'kind' | 'state' | 'hold' | 'parent'>>([
    ['P1', { kind: 'project', state: 'todo', hold: true, parent: null }],
    ['T2', { kind: 'task', state: 'done', hold: false, parent: 'P1' }],
    ['T3', { kind: 'task', state: 'doing', hold: false, parent: 'T2' }],
    ['T4', { kind: 'task', state: 'done', hold: false, parent: 'T3' }],
  ]);
  const state = (id: string, stage: TaskNode['state'], hold = false) =>
    nodes.set(id, { ...nodes.get(id)!, state: stage, hold });
  assert.equal(taskWaste('T4', nodes), null);
  state('T3', 'waiting');
  assert.equal(taskWaste('T4', nodes), 'stalled');
  state('T2', 'stopped', true);
  assert.equal(taskWaste('T4', nodes), 'stopped');
  state('T2', 'done');
  state('T3', 'doing', true);
  assert.equal(taskWaste('T4', nodes), 'stalled');
  state('T3', 'doing');
  state('T4', 'stopped');
  assert.equal(taskWaste('T4', nodes), 'stopped');
  assert.equal(taskWaste('T3', nodes), null);
});

function event(id: string, kind: TaskLog['kind'], offset: number, fields: Partial<TaskLog> = {}): TaskLog {
  return { id, kind, at: stamp(offset), actor: { kind: 'human' }, fromState: null, toState: null,
    title: null, description: null, ...fields };
}

const laterFrom = (log: readonly TaskLog[], logs: readonly (readonly TaskLog[])[]) =>
  laterInstructionsFrom(summarizeTaskLog(log).later, logs.map(each => summarizeTaskLog(each).later));

test('ordinary decisions stay on their original request and approvals still take precedence', () => {
  const initial = event('first', 'request_accepted', 1);
  const otherDone = event('other-done', 'reported', 20, { runId: 'R2', toState: 'done' });
  const fix = judged(event('fix', 'request_accepted', 10), { code: 'fix', cause: 'shortfall', aspects: [], of: initial.id });
  const question = event('question', 'asked', 5, { runId: 'R1', askedTo: null });
  const answer = event('answer', 'answered', 7, { questionId: question.id });
  const original = { id: 'R1', request: initial.id }, other = { id: 'R2', request: 'second' };
  const verdicts = (log: TaskLog[]) => recordedVerdicts([{ id: 'T1', log }], id =>
    id === initial.id ? { authorTask: null, task: 'T1', at: Date.parse(initial.at) } : undefined);
  for (const log of [[initial, fix, otherDone], [initial, question, answer, otherDone, { ...fix, at: stamp(30) }]]) {
    assert.equal(verdicts(log).of(original)?.taken.code, 'fix');
    assert.equal(verdicts(log).of(other), undefined);
  }
  const approval = judged(event('approval', 'review_approved', 25, { runId: 'R1', toState: 'done' }), { code: 'adopted', cause: null, aspects: [], of: initial.id });
  const addition = judged(event('addition', 'request_accepted', 30), { code: 'adopted', cause: null, aspects: [], of: initial.id });
  const log = [initial, approval, addition];
  assert.equal(verdicts(log).of(original)?.taken.code, 'adopted');
  assert.deepEqual(laterFrom(log, [log]).decisions.map(({ taken }) => taken.code), ['adopted', 'adopted']);
});

test('answers on the same Run count per question alongside an approval', () => {
  const initial = event('first', 'request_accepted', 1);
  const asked = (id: string, at: number, askedTo: string | null) => event(id, 'asked', at, { runId: 'R1', askedTo });
  const fix = { code: 'fix', cause: 'shortfall', aspects: [], of: 'R1' } as const;
  const adopt = { code: 'adopted', cause: null, aspects: [], of: 'R1' } as const;
  const log = [initial, asked('one', 5, null),
    judged(event('first-answer', 'answered', 10, { questionId: 'one' }), { ...fix, aspects: [] }),
    asked('two', 15, 'T2'),
    judged(event('second-answer', 'answered', 20, { questionId: 'two', actor: { kind: 'placement', placementId: 'parent' } }), { ...adopt, aspects: [] }, { actorTask: 'T2' }),
    judged(event('approval', 'review_approved', 25, { runId: 'R1', toState: 'done' }), { code: 'adopted', cause: null, aspects: [], of: initial.id })];
  assert.deepEqual(laterFrom(log, [log]).decisions.map(({ by, taken }) => [by, taken.code]),
    [['user', 'fix'], ['ai', 'adopted'], ['user', 'adopted']]);
});

test('first acceptance keeps its correction verdict apart from later instructions and unrecorded rework', () => {
  const created = event('created', 'created', 0, { toState: 'todo', userRequested: true });
  const first = event('first', 'request_accepted', 10, { fromState: 'todo' });
  const submit = event('submit', 'reported', 100, { fromState: 'doing', toState: 'waiting' });
  const accepted = event('accepted', 'review_approved', 200, { fromState: 'waiting', toState: 'done' });
  const during = event('during', 'request_accepted', 50, { fromState: 'doing' });
  const lateAnswer = event('later-answer', 'request_accepted', 300, { fromState: 'done', answers: 'question' });
  const backFromHold = event('unhold', 'reported', 150, { fromState: 'held', toState: 'waiting' });
  const base = [created, first, during, submit, backFromHold, accepted, lateAnswer];
  const facts = (log: TaskLog[]) => taskOutcome(log, 'doing', created.at);
  assert.deepEqual([facts(base).passed, facts(base).acceptance, facts(base).submits, facts(base).leadMs],
    [true, 'withoutChoiceOrCorrection', 1, 190]);
  // A request or send-back after acceptance stays in the instructions, not in the first acceptance verdict.
  assert.equal(facts([...base, event('later', 'request_accepted', 301, { fromState: 'done' })]).passed, true);
  const afterBack = facts([...base, event('send-back', 'review_sent_back', 302)]);
  assert.deepEqual([afterBack.passed, afterBack.instructions.sendBacks], [true, 1]);
  // Recorded send-backs and user corrections before acceptance are rework at acceptance.
  const sentBack = facts([created, first, submit, event('send-back', 'review_sent_back', 101), accepted]);
  assert.deepEqual([sentBack.passed, sentBack.acceptance], [false, 'sentBack']);
  const fix = judged(event('fix', 'request_accepted', 160, { fromState: 'doing' }),
    { code: 'fix', cause: 'shortfall', aspects: [], of: null });
  const corrected = facts([created, first, submit, fix, accepted]);
  assert.deepEqual([corrected.passed, corrected.acceptance], [false, 'corrected']);
  const update = event('update', 'request_accepted', 160, { fromState: 'doing' });
  const linked = event('link', 'linked', 161, { originCauseId: update.id, fromState: 'waiting', toState: 'doing' });
  const unrecorded = facts([created, first, submit, update, linked, accepted]);
  assert.deepEqual([unrecorded.passed, unrecorded.instructions.instructionsAtReview], [true, 1]);
  const workUpdate = { ...update, at: stamp(90) };
  const workHistory = facts([created, first, workUpdate, submit, linked, accepted]);
  assert.deepEqual([workHistory.passed, workHistory.instructions.instructionsDuringWork], [true, 1]);
  const held = event('during-hold', 'request_accepted', 80, { fromState: 'held' });
  const after = event('after', 'request_accepted', 310, { fromState: 'doing' });
  const sendBack = event('send-back', 'review_sent_back', 190);
  assert.deepEqual(facts([created, first, during, held, submit, update, linked, sendBack, accepted, lateAnswer, after]).instructions,
    { sendBacks: 1, instructionsAtReview: 1, instructionsAfterAccept: 1, instructionsDuringWork: 2 });
  const manual = event('manual', 'reported', 210, { fromState: 'doing', toState: 'done' });
  assert.equal(facts([created, manual]).acceptedAt, manual.at);
  assert.equal(facts([...base, manual]).acceptedAt, accepted.at);
});

test('a state-preserving link during review does not turn the initial instruction into rework', () => {
  const initial = event('initial', 'request_accepted', 0, { fromState: 'todo',
    actor: { kind: 'main', provider: 'codex', conversationId: 'synthetic' } });
  const submit = event('submit', 'reported', 10, { fromState: 'doing', toState: 'waiting' });
  const boundary = event('boundary', 'linked', 20, { originCauseId: initial.id, fromState: 'waiting', toState: null });
  const accepted = event('accepted', 'review_approved', 30, { fromState: 'waiting', toState: 'done' });
  assert.equal(taskOutcome([initial, submit, boundary, accepted], 'done', initial.at).passed, true);
});

test('stop uses the last real transition and the recorded cause at the local day boundary', () => {
  const created = event('create', 'created', 0, { toState: 'todo', userRequested: true });
  const stop = event('stop', 'reported', 10, { fromState: 'todo', toState: 'stopped' });
  const restart = event('restart', 'linked', 15, { fromState: 'stopped', toState: 'doing' });
  const propagated = event('propagated', 'linked', 21, { fromState: 'doing', toState: 'stopped', causeAt: stamp(19) });
  propagated.causeAt = '2026-03-08T00:00:00.019-05:00';
  const repeat = event('repeat', 'reported', 22, { fromState: 'stopped', toState: 'stopped' });
  assert.equal(taskOutcome([created, stop, restart], 'doing', created.at).finishedAt, null);
  assert.equal(taskOutcome([created, stop, restart, propagated, repeat], 'stopped', created.at).finishedAt, stamp(19));
  assert.equal(calendar('America/New_York')(Date.parse('2026-03-08T04:59:59.999Z')), '2026-03-07');
});

test('each user judgment is counted on its action date, independently of the task outcome', () => {
  const placement = { kind: 'placement', placementId: 'synthetic' } as const;
  const stage = { version: 1, policyVersion: 'fixture', ruleId: 'fixture', hold: false } as const;
  const log = [
    event('q1', 'asked', 1, { actor: placement, askedTo: null, decide: [{ title: 'Pick a color' }] }),
    event('a1', 'answered', 2, { questionId: 'q1' }),
    event('q2', 'asked', 3, { actor: placement, askedTo: null, decide: [{ title: 'Pick a shape' }] }),
    event('instruction', 'request_accepted', 4),
    event('withdrawn', 'question_withdrawn', 5, { actor: placement, questionId: 'q2', originCauseId: 'instruction' }),
    event('q3', 'asked', 6, { actor: placement, askedTo: null, decide: [{ title: 'Pick a time' }] }),
    event('a3', 'answered', 7, { actor: placement, questionId: 'q3' }),
    event('back', 'review_sent_back', 8, { actor: { kind: 'main', provider: 'codex', conversationId: 'fixture' } }),
    event('accept', 'review_approved', 9, { fromState: 'waiting', toState: 'done' }),
    event('redo', 'linked', 10, { fromState: 'done', toState: 'doing' }),
    event('ai-report', 'reported', 11, { actor: placement, fromState: 'doing', toState: 'done' }),
    event('accept-again', 'reported', 12, { fromState: 'doing', toState: 'done',
      stage: { ...stage, action: 'report_done', baseState: 'done' } }),
    event('hold', 'reported', 13, { fromState: 'doing', toState: 'held',
      stage: { ...stage, action: 'hold', baseState: 'doing', hold: true } }),
    event('repeat-hold', 'reported', 14, { fromState: 'held', toState: 'held' }),
    event('unhold', 'reported', 15, { fromState: 'held', toState: 'stopped',
      stage: { ...stage, action: 'unhold', baseState: 'stopped' } }),
    event('linked-stop', 'linked', 16, { fromState: 'doing', toState: 'stopped' }),
    event('stop', 'reported', 17, { fromState: 'doing', toState: 'stopped' }),
  ];
  assert.deepEqual(userJudgments(log, userQuestions(log)).sort((a, b) => a.at - b.at), [
    { kind: 'answers', at: epoch + 2 }, { kind: 'answers', at: epoch + 4 },
    { kind: 'sendBacks', at: epoch + 8 }, { kind: 'accepts', at: epoch + 9 },
    { kind: 'accepts', at: epoch + 12 }, { kind: 'stops', at: epoch + 13 }, { kind: 'stops', at: epoch + 17 },
  ]);
});

const run = (extra: Partial<RunEvidence> = {}): RunEvidence => ({
  id: 'R1', task: 'T1', role: 'owner', agent: 'codex', session: { provider: 'codex', id: 'session' },
  launch: { adapter: 'codex', values: { model: 'fictional' } },
  state: 'succeeded', created_at: stamp(0), started_at: stamp(10), ended_at: stamp(50), pids: { agent: 12 },
  usage: { includesEarlier: false, run: { input: 3, cacheRead: 4, cacheWrite: 5, output: 6 } },
  ...extra,
});

test('process evidence, elapsed time and first-session attribution have separate rules', () => {
  assert.equal(launchOf(run({ state: 'joined' })), null);
  assert.equal(launchOf(run({ state: 'queued' })), null);
  assert.equal(launchOf(run({ state: 'failed', pids: { agent: null } })), null);
  const ended = launchOf(run())!;
  const live = launchOf(run({ id: 'R2', state: 'running', started_at: stamp(55), ended_at: null, usage: null }))!;
  const includesEarlier = launchOf(run({ usage: { ...run().usage!, includesEarlier: true } }))!;
  assert.equal(runUsageMs(ended, epoch + 400), 40);
  assert.equal(runUsageMs(live, epoch + 75), 20);
  assert.equal(live.tokens, null);
  assert.deepEqual(includesEarlier.tokens, ended.tokens);
  assert.equal(firstLaunch([live, ended])?.id, 'R1');
  assert.equal(firstLaunch([{ ...live, started: ended.started }, ended])?.id, 'R1');
  assert.notEqual(conversationKey(ended), conversationKey({ ...live, provider: 'another' }));
});

test('review wait, hold, exact question closure and concurrent runs partition wall time', () => {
  const asker = { kind: 'placement', placementId: 'synthetic' } as const;
  const ownLog = [event('start', 'linked', 0, { toState: 'doing' }),
    event('first-asked', 'asked', 12, { askedTo: null, actor: asker, decide: [{}] }),
    event('second-asked', 'asked', 14, { askedTo: null, actor: asker, decide: [{}] }),
    event('second-answer', 'answered', 17, { questionId: 'second-asked' }),
    event('waiting', 'reported', 20, { toState: 'waiting' }),
    event('hold', 'reported', 30, { toState: 'held' }),
    event('doing', 'reported', 35, { toState: 'doing' }),
    event('first-withdrawn', 'question_withdrawn', 39, { questionId: 'first-asked' }),
    event('stop', 'reported', 50, { toState: 'stopped' })];
  const own = userQuestions(ownLog);
  assert.deepEqual(own.map(({ to, answered }) => [to, answered]), [[epoch + 39, false], [epoch + 17, true]]);
  const child = userQuestions([
    event('child-q', 'asked', 39, { askedTo: null, actor: asker, decide: [{}] }),
    event('child-stop', 'reported', 45, { toState: 'stopped' }),
  ]);
  const launch = launchOf(run())!;
  const { time, band } = clocks(ownLog, own, child, [launch, { ...launch, id: 'R2' }], epoch, epoch + 60, epoch + 60);
  assert.deepEqual(time, { review: 10, answer: 18, ai: 7, other: 25 });
  assert.equal(band.find(piece => piece.from === stamp(35))?.to, stamp(39));
});

test('periods use civil days, complete calendar buckets, and a minimum share denominator', () => {
  // The days kept per quarter hour turn when the zone's day does, a 45-minute offset and a DST change included.
  for (const [zone, around] of [['Asia/Kathmandu', '2026-03-08T18:15:00Z'], ['America/New_York', '2026-03-08T05:00:00Z']] as const) {
    const kept = calendar(zone), direct = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    for (let pass = 0; pass < 2; pass++)
      for (let time = Date.parse(around) - 3_600_000; time <= Date.parse(around) + 3_600_000; time += 59_999)
        assert.equal(kept(time), direct.format(time), `${zone} ${new Date(time).toISOString()}`);
  }
  const date = calendar('America/New_York');
  assert.equal(date(Date.parse('2026-03-09T03:59:59Z')), '2026-03-08');
  assert.equal(date(Date.parse('2026-03-09T04:00:00Z')), '2026-03-09');
  const head = makeHead(null, 'America/New_York', '2026-03-09', '2026-02-24', { period: '7d' });
  assert.deepEqual(head.period, { from: '2026-03-03', to: '2026-03-09' });
  assert.deepEqual(head.previous, { from: '2026-02-24', to: '2026-03-02' });
  assert.equal(makeHead(null, 'UTC', head.today, head.firstDay, { period: 'all' }).previous, null);
  // Nothing recorded yet: the chosen span keeps its days (every count zero), and the chart draws all of them.
  const empty = makeHead(null, 'UTC', '2026-03-09', null, { period: '7d' });
  assert.deepEqual([empty.firstDay, empty.period, empty.previous], [null, { from: '2026-03-03', to: '2026-03-09' }, null]);
  assert.equal(analysisChartStart(empty), '2026-03-03');
  assert.deepEqual(makeHead(null, 'UTC', '2026-03-09', null, { period: 'all' }).period, { from: '2026-03-09', to: '2026-03-09' });
  assert.equal(analysisChartStart(head), '2026-02-24');
  assert.deepEqual(buckets('2026-02-28', '2026-03-09', 'month'), [
    { from: '2026-02-28', to: '2026-02-28', complete: false },
    { from: '2026-03-01', to: '2026-03-09', complete: false },
  ]);
  assert.equal(buckets('2026-02-28', '2026-03-09', 'week')[1]!.complete, true);
  const month = { from: '2026-03-01', to: '2026-03-31' };
  assert.deepEqual(makeHead(null, 'America/New_York', month.to, '2026-01-29', month).previous,
    { from: '2026-01-29', to: '2026-02-28' });
  assert.equal(makeHead(null, 'UTC', month.to, '2026-01-30', month).previous, null);
  for (const schema of [analysisTasksInput, analysisUsageInput]) {
    assert.equal(schema.safeParse({ bucket: 'month', ...month }).success, true);
    assert.equal(schema.safeParse({ bucket: 'month', ...month, period: '7d' }).success, false);
    assert.equal(schema.safeParse({ bucket: 'month', ...month, end: month.to }).success, false);
    assert.equal(schema.safeParse({ bucket: 'month', from: month.from }).success, false);
  }
  assert.equal(shareOf(9, 9), null);
  assert.equal(shareOf(9, 10), 0.9);
  assert.equal(analysisListInput.safeParse({ set: 'used', period: 'all', value: 'calls', by: 'model', key: 'some-model' }).success, false);
  assert.equal(analysisListInput.safeParse({ set: 'used', period: 'all', value: 'answers' }).success, false);
  assert.equal(analysisListInput.safeParse({ set: 'judged', period: 'all', value: 'questions' }).success, false);
  assert.equal(analysisListInput.safeParse({ set: 'judged', period: 'all', value: 'answer' }).success, false);
});

test('waiting snapshots share the clocks, keep a continuous wait across kinds and split elapsed days at 1, 3 and 7', () => {
  const day = 86_400_000, at = (offset: number) => epoch + offset;
  const log = [
    event('start', 'linked', 0, { toState: 'doing' }),
    event('submit', 'reported', day, { toState: 'waiting' }),
    event('resume', 'linked', 2 * day, { toState: 'doing' }),
    event('hold', 'reported', 9 * day, { toState: 'held' }),
    event('unhold', 'reported', 10 * day, { toState: 'doing' }),
    event('stop', 'reported', 11 * day, { toState: 'stopped' }),
  ];
  const ask = (id: string, from: number, accept: boolean, to: number | null = null) =>
    ({ id, from: at(from), to, accept, answered: false, replacedBy: null, parts: null, recommends: [] });
  const own = [ask('accept', 0, true, at(day))], children = [ask('question', day / 2, false)];
  const waits = userWaits(log, own, children, epoch);
  assert.equal(waitAt(waits, at(0))?.kind, 'review');
  assert.equal(waitAt(waits, at(day))?.kind, 'review');
  assert.deepEqual(waitAt(waits, at(2 * day)), { kind: 'answer', from: at(2 * day), to: at(9 * day), since: epoch });
  assert.equal(waitAt(waits, at(9 * day)), undefined);
  assert.equal(waitAt(waits, at(10 * day))?.since, at(10 * day));
  assert.equal(waitAt(waits, at(11 * day)), undefined);
  assert.deepEqual([day - 1, day, 3 * day - 1, 3 * day, 7 * day - 1, 7 * day].map(waitAge),
    ['under1Day', 'from1To3Days', 'from1To3Days', 'from3To7Days', 'from3To7Days', 'atLeast7Days']);
  const clock = clocks(log, own, children, [], epoch, at(12 * day), at(12 * day));
  assert.deepEqual(clock.time, { review: 2 * day, answer: 8 * day, ai: 0, other: 2 * day });
  assert.deepEqual(clock.waits, [{ from: epoch, to: at(9 * day) }, { from: at(10 * day), to: at(11 * day) }]);
});

test('PR links use a normalized full repository key', () => {
  const links = prLinks(['[one](https://github.com/Fictional/App/pull/2/files) https://github.com/fictional/app/pull/2#issue',
    'https://github.com/fictional/other/pull/2 https://github.com/fictional/app/pull/abc http://github.com/fictional/app/pull/3']);
  assert.deepEqual([...links], ['https://github.com/fictional/app/pull/2', 'https://github.com/fictional/other/pull/2']);
});

test('Claude and bridge tally each observed tool once, with skill, MCP and delegation evidence', () => {
  const claude = new TallyParser('claude', 'claude', 'session');
  const items = (parent: string | null, ...content: unknown[]) => claude.observe({
    type: 'assistant', session_id: 'session', parent_tool_use_id: parent, message: { content },
  });
  const call = (id: string, name: string, input = {}) => ({ type: 'tool_use', id, name, input });
  items(null, call('skill', 'Skill', { skill: 'example' }), call('read', 'Read', { file_path: '/some/skills/example/SKILL.md' }),
    call('shell', 'Bash', { command: 'head /some/skills/example/references/page.md' }), call('mcp', 'mcp__server__search'));
  items('parent', call('child', 'mcp__server__search'));
  items(null, call('skill', 'Skill', { skill: 'example' }));
  const observed = claude.finish('complete');
  assert.deepEqual(observed.skills.example, { call: 1, read: 2 });
  assert.equal(observed.tools.Skill, 1);
  assert.equal(observed.mcp['server:search'], 1);
  assert.equal(observed.subagentTools, 1);

  {
    const bridge = new TallyParser('codex', 'codex', null);
    bridge.observe({ type: 'item.started', item: { id: 'cmd', type: 'command_execution', command: "bash -lc 'cat /a/skills/b/SKILL.md'" } });
    bridge.observe({ type: 'item.completed', item: { id: 'cmd', type: 'command_execution' } });
    bridge.observe({ type: 'item.completed', item: { id: 'image', type: 'image_view' } });
    bridge.observe({ type: 'item.completed', item: { id: 'r', type: 'reasoning' } });
    bridge.observe({ type: 'item.started', item: { id: 'm', type: 'mcp_tool_call' } });
    bridge.observe({ type: 'item.completed', item: { id: 'm', type: 'mcp_tool_call', server: 'server', tool: 'read' } });
    bridge.observe({ type: 'item.completed', item: { id: 'config', type: 'agent_configuration', model: 'test-model' } });
    const counts = bridge.finish('complete');
    assert.deepEqual({ ...counts.tools }, { command_execution: 1, image_view: 1 });
    assert.equal(counts.skills.b?.read, 1);
    assert.equal(counts.mcp['server:read'], 1);
    assert.equal(counts.model, 'test-model');
  }

  // Every other bridge says a call by its agent's own name for the tool, with the arguments as its agent names them.
  for (const [adapter, command, file] of [['copilot', 'bash', 'view'], ['pi', 'bash', 'read'], ['grok', 'run_terminal_command', 'read_file'],
    ['agy', 'run_command', 'view_file'], ['opencode', 'bash', 'read']] as const) {
    const bridge = new TallyParser(adapter, adapter, null);
    const rows: unknown[] = [], io = { emit: (...events: unknown[]) => { rows.push(...events); } };
    const done = (id: string) => emitToolEnd(io, id, 'ok', false);
    emitToolStart(io, 'cmd', command, { [adapter === 'agy' ? 'CommandLine' : 'command']: 'cat /a/skills/b/SKILL.md' }); done('cmd');
    emitToolStart(io, 'file', file, { [adapter === 'agy' ? 'AbsolutePath' : 'path']: '/a/skills/c/SKILL.md' }); done('file');
    emitToolStart(io, 'mcp', 'mcp__server__read', {}); done('mcp');
    emitToolStart(io, 'skill', 'skill', { name: 'd' }); done('skill');
    for (const row of [{ type: 'item.completed', item: { type: 'agent_configuration', model: 'test-model' } }, ...rows, rows[0]]) bridge.observe(row);
    const counts = bridge.finish('complete');
    assert.deepEqual({ ...counts.tools }, { command_execution: 1, [file]: 1, skill: 1 }, adapter);
    assert.deepEqual({ ...counts.skills }, { b: { call: 0, read: 1 }, c: { call: 0, read: 1 }, d: { call: 1, read: 0 } }, adapter);
    assert.deepEqual({ ...counts.mcp }, { 'server:read': 1 }, adapter);
    assert.equal(counts.model, 'test-model', adapter);
  }
});

test('Claude and bridge tally skill reads in compound shell commands', () => {
  const commands = [
    "cat '/sample/skills/first/SKILL.md'\ncat '/sample/skills/second/references/owner.md'",
    "echo 'text; cat /sample/skills/quoted/SKILL.md | more' ; cat ~/.example/skills/third/references/owner.md",
    'wc -l ~/.example/skills/fourth/SKILL.md; sed -n 1,200p ~/.example/skills/fourth/SKILL.md',
    'cat /sample/skills/fifth/SKILL.md | head -80; grep -n "^#" /sample/skills/sixth/SKILL.md | head -40',
    'more /sample/skills/seventh/SKILL.md && rg text /sample/skills/eighth/SKILL.md || awk 1 /sample/skills/ninth/SKILL.md',
    'bat /sample/skills/tenth/SKILL.md > /sample/skills/output/SKILL.md',
    'sed -i 1p /sample/skills/edit/SKILL.md; sed -ni.bak 1p /sample/skills/edit/SKILL.md; sed --in-place 1p /sample/skills/edit/SKILL.md',
    'cp /sample/skills/copy/SKILL.md /sample/skills/destination/SKILL.md; mv old /sample/skills/move/SKILL.md',
    'cat "not;a|path" # cat /sample/skills/comment/SKILL.md\ncat /sample/skills/after-comment/SKILL.md',
    "cat <<'NOTE' > /sample/skills/output/SKILL.md\ncat /sample/skills/here-doc/SKILL.md\nNOTE\ncat \\\n /sample/skills/after-here-doc/SKILL.md",
  ];
  const expected = Object.fromEntries([
    'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
    'after-comment', 'after-here-doc',
  ].map(skill => [skill, { call: 0, read: 1 }]));
  for (const adapter of ['claude', 'codex']) {
    const parser = new TallyParser(adapter, adapter, null);
    for (const [index, command] of commands.entries()) {
      const id = String(index);
      if (adapter === 'claude') {
        parser.observe({ type: 'assistant', message: { content: [
          { type: 'tool_use', id, name: 'Bash', input: { command } },
        ] } });
      } else {
        const script = "/bin/bash -lc '" + command.replaceAll("'", "'\\''") + "'";
        parser.observe({ type: 'item.started', item: { id, type: 'command_execution', command: script } });
        parser.observe({ type: 'item.completed', item: { id, type: 'command_execution', command: script } });
      }
    }
    assert.deepEqual({ ...parser.finish('complete').skills }, expected, adapter);
  }
});

test('serve reads the analysis ahead once, when it is quiet, and not after it closes', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let warmed = 0, quiet = false;
  const stop = warmAnalysisWhenIdle({ warm: async () => { warmed++; } }, () => quiet);
  t.mock.timers.tick(3000);
  assert.equal(warmed, 0);
  quiet = true;
  t.mock.timers.tick(1000);
  assert.equal(warmed, 1);
  t.mock.timers.tick(60_000);
  assert.equal(warmed, 1);
  stop();
  const closed = warmAnalysisWhenIdle({ warm: async () => { warmed++; } }, () => true);
  closed();
  t.mock.timers.tick(60_000);
  assert.equal(warmed, 1);
});

test('a question asking to take a result is a review round, and an instruction in place of its answer is rework', () => {
  const asker = { kind: 'placement', placementId: 'synthetic' } as const;
  const coordinator = { kind: 'main', provider: 'claude', conversationId: 'synthetic' } as const;
  const accept = [{ decide_question: 'Take the result?', decide_kind: 'accept' }];
  const initial = event('initial', 'request_accepted', 0, { fromState: 'todo' });
  const asked = event('asked', 'asked', 10, { askedTo: null, actor: asker, decide: accept });
  const fix = judged(event('fix', 'request_accepted', 20, { fromState: 'doing', actor: coordinator }),
    { code: 'fix', cause: 'shortfall', aspects: [], of: null });
  const withdrawn = event('withdrawn', 'question_withdrawn', 20, { questionId: asked.id, originCauseId: fix.id, actor: coordinator });
  const again = event('again', 'asked', 30, { askedTo: null, actor: asker, decide: accept });
  const yes = event('yes', 'answered', 40, { questionId: again.id });
  const submit = event('submit', 'reported', 50, { fromState: 'doing', toState: 'waiting' });
  const approved = event('approved', 'review_approved', 60, { fromState: 'waiting', toState: 'done' });
  const start = event('start', 'linked', 0, { fromState: 'todo', toState: 'doing' });
  const log = [initial, start, asked, withdrawn, fix, again, yes, submit, approved];
  const outcome = taskOutcome(log, 'done', initial.at, userQuestions(log));
  assert.deepEqual([outcome.submits, outcome.passed], [3, false]);
  assert.deepEqual(outcome.instructions, { sendBacks: 0, instructionsAtReview: 1, instructionsAfterAccept: 0, instructionsDuringWork: 0 });
  // Answered at once: two rounds (the question and the submit), still taken as it was.
  const clean = [initial, again, yes, submit, approved];
  assert.equal(taskOutcome(clean, 'done', initial.at, userQuestions(clean)).passed, true);
  // A child's question replaced in the child's own log is the unit's rework too.
  const child = [asked, withdrawn, fix];
  assert.equal(taskOutcomeFromHistories(clean, 'done', initial.at, [...userQuestions(clean), ...userQuestions(child)],
    [laterHistoryOf(clean), laterHistoryOf(child)]).passed, false);
  const lateFix = judged(event('late-fix', 'answered', 61, { questionId: asked.id }),
    { code: 'fix', cause: 'shortfall', aspects: [], of: null });
  const lateAnswer = [initial, asked, approved, lateFix];
  assert.equal(taskOutcome(lateAnswer, 'done', initial.at, userQuestions(lateAnswer)).passed, true);
  // A question with no decide_kind is not a review round, whatever its words say.
  const older = [initial, { ...again, decide: [{ decide_question: 'PR #1 を main にマージしてよいか' }] }, yes, submit, approved];
  assert.deepEqual(userQuestions(older).map(({ accept }) => accept), [false]);
  // Its open time is review time, not answer time.
  const { time, waits } = clocks(log, userQuestions(log), [], [], epoch, epoch + 60, epoch + 60);
  assert.deepEqual([time.review, time.answer], [10 + 10 + 10, 0]);
  assert.deepEqual(waits, [{ from: epoch + 10, to: epoch + 20 }, { from: epoch + 30, to: epoch + 40 }, { from: epoch + 50, to: epoch + 60 }]);
  // Each round runs until its review closed, the last to the end, as many as the count; a Run's tokens go to the round it started in.
  const tokens = { input: 1, cacheRead: 2, cacheWrite: 3, output: 4 };
  const run = { started: epoch + 25, ended: epoch + 28, live: false, tokens, id: 'R1', agent: 'a', model: null, effort: null, task: 'T1', provider: 'p', session: null };
  assert.deepEqual(reviewRounds(log, userQuestions(log), [run], epoch, epoch + 60),
    [{ from: epoch, to: epoch + 20, tokens: 0 }, { from: epoch + 20, to: epoch + 40, tokens: 10 }, { from: epoch + 40, to: epoch + 60, tokens: 0 }]);
  // A hold in review keeps the round open; a Run after the acceptance is in none.
  const held = [initial, start, submit, event('hold', 'reported', 52, { fromState: 'waiting', toState: 'held' }),
    event('unhold', 'reported', 54, { fromState: 'held', toState: 'waiting' }), approved];
  assert.deepEqual(reviewRounds(held, [], [{ ...run, started: epoch + 65 }], epoch, epoch + 60), [{ from: epoch, to: epoch + 60, tokens: 0 }]);
});

test('a wait is split by where the user was: away after 30 idle minutes, else the task of their next action', () => {
  const minute = 60_000, at = (m: number) => epoch + m * minute;
  const activity = [{ at: at(-5), task: 'T1' }, { at: at(10), task: 'T2' }, { at: at(20), task: null },
    { at: at(200), task: 'T3' }, { at: at(210), task: 'T9' }, { at: at(215), task: 'T1' }];
  const here = (task: string) => task === 'T1' || task === 'T9';
  // 0–10 before an action on another task, 10–20 before a message naming no task, 20–200 away, then 200–215 before
  // actions on a task under this one and on this one.
  assert.deepEqual(splitWaits([{ from: at(0), to: at(215) }], activity, here, at(300)),
    { split: { away: 180 * minute, otherTasks: 20 * minute, thisTask: 15 * minute }, settled: true });
  // A wait still open runs to now: free for this task until 30 minutes pass, away after.
  // The same wait read before and after 30 minutes pass: it moves until then, and is settled after.
  assert.deepEqual(splitWaits([{ from: at(216), to: at(240) }], activity, here, at(240)),
    { split: { away: 0, otherTasks: 0, thisTask: 24 * minute }, settled: false });
  assert.deepEqual(splitWaits([{ from: at(216), to: at(240) }], activity, here, at(300)),
    { split: { away: 24 * minute, otherTasks: 0, thisTask: 0 }, settled: true });
});

test('clues count answers by item, replaced questions and labeled instructions, most frequent kind first', () => {
  const question = (fields: object) => ({ id: 'q', from: 0, to: 1, answered: true, accept: false,
    replacedBy: null, parts: null, recommends: [true, false], ...fields });
  const unit = { outcome: { acceptedAt: null }, asked: [
    question({ parts: { source: 'user', words: false, items: [
      { n: 1, kind: 'choice', choice: 1, recommended: true, words: false }, { n: 2, kind: 'unmatched', words: true }] } }),
    question({}), question({ answered: false, replacedBy: 'fix' })],
  instructions: { count: 3, unclassifiedInstructions: 1, decisions: [{ by: 'user', taken: { code: 'fix', cause: 'shortfall', aspects: ['look_feel', 'speed'], of: 'a' } },
    { by: 'ai', taken: { code: 'fix', cause: 'shortfall', aspects: ['look_feel'], of: 'b' } }] } } as unknown as Parameters<CluesSum['add']>[0];
  const sum = new CluesSum();
  sum.add(unit, { away: 1, otherTasks: 2, thisTask: 3 });
  assert.deepEqual(sum.clues(), { waits: { away: 1, otherTasks: 2, thisTask: 3 },
    answerItems: { total: 2, choice: 1, recommended: 1, recommendable: 1, other: 0, stop: 0, unmatched: 1 },
    questionsReplaced: 1,
    decisions: { total: 2, unclassifiedInstructions: 1, taken: [{ kind: 'fix', count: 2 }], causes: [{ kind: 'shortfall', count: 2 }],
      aspects: [{ kind: 'look_feel', count: 2 }, { kind: 'speed', count: 1 }],
      by: { user: { taken: [{ kind: 'fix', count: 1 }], causes: [{ kind: 'shortfall', count: 1 }],
        aspects: [{ kind: 'look_feel', count: 1 }, { kind: 'speed', count: 1 }] },
      ai: { taken: [{ kind: 'fix', count: 1 }], causes: [{ kind: 'shortfall', count: 1 }], aspects: [{ kind: 'look_feel', count: 1 }] } } } });
});

test('an instruction naming a withdrawn question, a later question, labels and a done time each count where they belong', () => {
  const asker = { kind: 'placement', placementId: 'synthetic' } as const;
  const accept = [{ decide_question: 'Take the result?', decide_kind: 'accept' }];
  const initial = event('initial', 'request_accepted', 0, { fromState: 'todo' });
  const start = event('start', 'linked', 0, { fromState: 'todo', toState: 'doing' });
  const asked = event('asked', 'asked', 10, { askedTo: null, actor: asker, decide: accept });
  // The owner withdrew it; the user's fix names it afterwards.
  const withdrawn = event('withdrawn', 'question_withdrawn', 15, { questionId: asked.id, actor: asker });
  const fix = judged(event('fix', 'request_accepted', 20, { fromState: 'doing', answers: asked.id }),
    { code: 'fix', cause: 'shortfall', aspects: [], of: null });
  const submit = event('submit', 'reported', 50, { fromState: 'doing', toState: 'waiting' });
  const approved = event('approved', 'review_approved', 60, { fromState: 'waiting', toState: 'done' });
  const log = [initial, start, asked, withdrawn, fix, submit, approved];
  const outcome = taskOutcome(log, 'done', initial.at, userQuestions(log));
  assert.deepEqual([outcome.passed, outcome.instructions.instructionsAtReview, userQuestions(log)[0]!.replacedBy], [false, 1, null]);
  assert.equal(userQuestions(log)[0]!.instructionResponse?.id, fix.id);
  // A question asked before the request is neither a round nor rework.
  const early = { ...asked, at: stamp(-5) };
  assert.equal(taskOutcome([early, initial, start, submit, approved], 'done', initial.at, userQuestions([early])).submits, 1);
  // A decision on the initial request does not classify a later instruction.
  const later = event('later', 'request_accepted', 30, { fromState: 'doing' });
  const decidedInitial: TaskLog = judged(initial, { code: 'adopted', cause: null, aspects: [], of: null });
  const decidedLater: TaskLog = judged(later, { code: 'fix', cause: 'shortfall', aspects: ['speed'], of: null });
  assert.deepEqual(laterFrom([decidedInitial, later], [[decidedInitial, later]]), { count: 1, unclassifiedInstructions: 1, decisions: [] });
  assert.equal(laterFrom([initial, decidedLater], [[initial, decidedLater]]).decisions.length, 1);
  const continued = judged(later, { code: 'continue', cause: null, aspects: [], of: null });
  assert.deepEqual(laterFrom([initial, continued], [[initial, continued]]), { count: 1, unclassifiedInstructions: 0, decisions: [] });
  // Done by its owner without acceptance: dated when it was done.
  const done = event('done', 'reported', 40, { fromState: 'doing', toState: 'done', actor: asker });
  assert.deepEqual(Object.values((({ outcome, doneAt, finishedAt }) => ({ outcome, doneAt, finishedAt }))(taskOutcome([initial, start, done], 'done', initial.at))),
    ['doneUnaccepted', done.at, null]);
});

test('a replacing instruction after acceptance, a send-back label, an instruction before the request and a blank recommendation', () => {
  const asker = { kind: 'placement', placementId: 'synthetic' } as const;
  const initial = event('initial', 'request_accepted', 10, { fromState: 'todo' });
  const asked = event('asked', 'asked', 20, { askedTo: null, actor: asker, decide: [{ decide_question: 'Take it?', decide_kind: 'accept',
    decide_choices: [{ decide_choice: 'Take', decide_choice_recommended: '  ' }, { decide_choice: 'Fix' }] }] });
  const withdrawn = event('withdrawn', 'question_withdrawn', 25, { questionId: asked.id, actor: asker });
  const approved = event('approved', 'review_approved', 30, { fromState: 'waiting', toState: 'done' });
  const fix = event('fix', 'request_accepted', 40, { fromState: 'done', answers: asked.id });
  const log = [initial, asked, withdrawn, approved, fix];
  const [question] = userQuestions(log);
  assert.deepEqual([question!.instructionResponse?.at, question!.recommends], [epoch + 40, [false]]);
  assert.deepEqual(Object.values(taskOutcome(log, 'done', initial.at, [question!]).instructions), [0, 0, 1, 0]);
  const before = event('before', 'request_accepted', 0, { fromState: 'todo' });
  const sendBack = judged(event('back', 'review_sent_back', 50), { code: 'fix', cause: 'shortfall', aspects: ['speed'], of: null });
  assert.deepEqual(laterFrom([initial], [[initial, sendBack], [before]]), { count: 1, unclassifiedInstructions: 0, decisions: [{ by: 'user', taken: sendBack.decisions?.[0]?.taken }] });
});

test('summarizeTaskLog matches full-log analysis rules and preserves unit worker counts', () => {
  const owner = { kind: 'placement', placementId: 'PL-owner' } as const;
  const created = event('created', 'created', 0, { toState: 'todo', title: 'Large title', description: 'Large description' });
  const initial = event('req-1', 'request_accepted', 10, { fromState: 'todo', toState: 'doing', title: 'Initial request', description: 'Body' });
  const noise = event('note-1', 'reported', 20, { actor: owner, title: 'Progress', description: 'x'.repeat(2048) });
  const member = event('mem-1', 'placement_changed', 25, { actor: owner, placementEffect: 'member', placementId: 'PL-1' });
  const asked = event('ask-1', 'asked', 30, { actor: owner, askedTo: null,
    decide: [{ decide_kind: 'accept', decide_question: 'Ship?' }] });
  const answered = event('ans-1', 'answered', 40, { answers: 'ask-1' });
  const submit = event('sub-1', 'reported', 50, { actor: owner, fromState: 'doing', toState: 'waiting', title: 'Done', description: 'Summary' });
  const back = judged(event('back-1', 'review_sent_back', 60, { fromState: 'waiting', toState: 'doing', title: 'Fix' }),
    { code: 'fix', cause: 'shortfall', aspects: ['speed'], of: null });
  const submit2 = event('sub-2', 'reported', 70, { actor: owner, fromState: 'doing', toState: 'waiting' });
  const approved = event('ok-1', 'review_approved', 80, { fromState: 'waiting', toState: 'done' });
  const log = [created, initial, noise, member, asked, answered, submit, back, submit2, approved];
  const child = [event('c-req', 'request_accepted', 45, { fromState: 'todo', toState: 'doing' })];

  const summary = summarizeTaskLog(log);
  const childSummary = summarizeTaskLog(child);

  const rawQuestions = userQuestions(log);
  assert.deepEqual(summary.questions, rawQuestions);
  assert.deepEqual(summary.judgments, userJudgments(log, rawQuestions));
  assert.deepEqual(laterInstructionsFrom(summary.later, [summary.later, childSummary.later]), {
    count: 2,
    unclassifiedInstructions: 1,
    decisions: [{ by: 'user', taken: back.decisions?.[0]?.taken }],
  });
  assert.deepEqual(taskOutcomeFromHistories(summary.timeline, 'done', created.at, summary.questions, [summary.later]),
    taskOutcome(log, 'done', created.at, rawQuestions));
  assert.deepEqual(clocks(summary.timeline, summary.questions, [], [], epoch + 10, epoch + 80, epoch + 80),
    clocks(log, rawQuestions, [], [], epoch + 10, epoch + 80, epoch + 80));
  assert.deepEqual(userWaits(summary.timeline, summary.questions, [], epoch + 10), userWaits(log, rawQuestions, [], epoch + 10));
  assert.deepEqual(reviewRounds(summary.timeline, summary.questions, [], epoch + 10, epoch + 80),
    reviewRounds(log, rawQuestions, [], epoch + 10, epoch + 80));
  assert.deepEqual(unitMarks(summary.timeline, epoch + 10, epoch + 80), unitMarks(log, epoch + 10, epoch + 80));
  assert.equal(lastEndedAt(summary.timeline, epoch + 100), lastEndedAt(log, epoch + 100));

  const rootNode: TaskNode = {
    internal: 'internal-1', id: 'T1', title: 'Unit', parent: 'P1', project: 'P1',
    kind: 'task', lifecycle: 'active', requested: true, state: 'done', hold: false, created: created.at,
  };
  const histories = new Map([['T1', summary], ['T2', childSummary]]);
  const unitWithAdditionalMember = unitFacts(rootNode, ['T1', 'T2'], histories, new Map(), null, [], new Map(), ['PL-2']);
  assert.equal(unitWithAdditionalMember.workers, 2);
  const unitWithSameMember = unitFacts(rootNode, ['T1', 'T2'], histories, new Map(), null, [], new Map(), ['PL-1']);
  assert.equal(unitWithSameMember.workers, 1);
});

test('reviewRounds excludes live-run partial tokens and DailyUsage.count(null) aggregates all days', async () => {
  const initial = event('initial', 'request_accepted', 0, { fromState: 'todo' });
  const submit = event('submit', 'reported', 50, { fromState: 'doing', toState: 'waiting' });
  const approved = event('approved', 'review_approved', 60, { fromState: 'waiting', toState: 'done' });
  const log = [initial, submit, approved];
  const tokens = { input: 10, cacheRead: 20, cacheWrite: 30, output: 40 };
  const finished = { started: epoch + 10, ended: epoch + 20, live: false, tokens, id: 'R1', agent: 'a', model: null, effort: null, task: 'T1', provider: 'p', session: null };
  const livePartial = { ...finished, id: 'R2', started: epoch + 25, ended: null, live: true };
  assert.deepEqual(reviewRounds(log, [], [finished, livePartial], epoch, epoch + 60),
    [{ from: epoch, to: epoch + 60, tokens: 100 }]);

  const day1Launch = { ...finished, id: 'R1', started: epoch + 10, ended: epoch + 50 };
  const day2Launch = { ...finished, id: 'R3', started: epoch + 90_000_000, ended: epoch + 90_000_030, tokens: { input: 1, cacheRead: 2, cacheWrite: 3, output: 4 } };
  const byDay = new Map([
    ['2026-03-08', [{ run: day1Launch, day: '2026-03-08', unit: 'T1', slot: 0, waste: undefined }]],
    ['2026-03-09', [{ run: day2Launch, day: '2026-03-09', unit: 'T2', slot: 1, waste: 'stopped' as const }]],
  ]);
  const daily = await DailyUsage.fromByDay(byDay, new Set(['R1', 'R3']), { due: false, pause: async () => {} });
  const all = daily.count(null, epoch + 100_000_000);
  assert.deepEqual(all, {
    launches: 2,
    runMs: 70,
    live: 0,
    newConversations: 2,
    tokens: { input: 11, output: 44, cache: 55 },
    tokensUnknown: 0,
    tasks: 2,
    wasted: { stopped: 10, stalled: 0 },
  });
});

test('waitsOfResult reports canonical settled state from splitWaits and caches only settled finished units', () => {
  const minute = 60_000, at = (m: number) => epoch + m * minute;
  const created = event('c', 'created', 0);
  const start = event('s', 'linked', 0, { fromState: 'todo', toState: 'doing' });
  const submit = event('sub', 'reported', 10 * minute, { fromState: 'doing', toState: 'waiting' });
  const approved = event('ok', 'review_approved', 20 * minute, { fromState: 'waiting', toState: 'done' });
  const summary = summarizeTaskLog([created, start, submit, approved]);
  const node: TaskNode = {
    internal: 'internal-1', id: 'T1', title: 'Unit', parent: 'P1', project: 'P1',
    kind: 'task', lifecycle: 'active', requested: true, state: 'done', hold: false, created: created.at,
  };
  const unit = unitFacts(node, ['T1'], new Map([['T1', summary]]), new Map(), null, [], new Map(), []);

  // Case 1: no user activity after the wait -> unsettled before AWAY_MS (30 min), settled after.
  const noAfterFacts = {
    nodes: new Map([['T1', node]]),
    units: new Map([['T1', unit]]),
    rootOf: new Map([['T1', 'T1']]),
    usageRootOf: new Map([['T1', 'T1']]),
    first: new Set<string>(),
    activity: () => [{ at: at(5), task: 'T1' }],
  } as unknown as AnalysisFacts;
  const early = waitsOfResult(noAfterFacts, unit, at(25)); // 20 min since last activity (< 30 min)
  assert.deepEqual(early, { split: { away: 0, otherTasks: 0, thisTask: 10 * minute }, settled: false });
  const later = waitsOfResult(noAfterFacts, unit, at(40)); // 35 min since last activity (>= 30 min)
  assert.deepEqual(later, { split: { away: 10 * minute, otherTasks: 0, thisTask: 0 }, settled: true });

  // Case 2: approval itself is recorded in activity -> settled immediately at approval time.
  const withApprovalFacts = {
    ...noAfterFacts,
    activity: () => [{ at: at(5), task: 'T1' }, { at: at(20), task: 'T1' }],
  } as unknown as AnalysisFacts;
  assert.deepEqual(waitsOfResult(withApprovalFacts, unit, at(20)), {
    split: { away: 0, otherTasks: 0, thisTask: 10 * minute },
    settled: true,
  });
});

test('first acceptance separates merge follow-ups, explicit send-backs and question corrections', async () => {
  const asker = { kind: 'placement', placementId: 'synthetic' } as const;
  const initial = event('initial', 'request_accepted', 0, { toState: 'doing' });
  const submit = (id: string, at: number) => event(id, 'reported', at, { actor: asker, fromState: 'doing', toState: 'waiting' });
  const back = (id: string, at: number) => event(id, 'review_sent_back', at, { fromState: 'waiting', toState: 'doing' });
  const accepted = event('accepted', 'review_approved', 120, { fromState: 'waiting', toState: 'done' });
  const ask = (id: string, at: number, kind: 'accept' | 'choose') => event(id, 'asked', at, {
    actor: asker, askedTo: null, decide: [{
      decide_kind: kind, decide_question: 'Take the result?', decide_choices: [{ decide_choice: 'Yes', decide_choice_recommended: 'Ready' }],
    }],
  });
  const answer = (id: string, at: number, questionId: string, source: 'user' | 'relay', matched: boolean) =>
    event(id, 'answered', at, { questionId, answerParts: { source, words: false,
      items: [matched ? { n: 1, kind: 'choice', words: false, choice: 1, recommended: true } : { n: 1, kind: 'unmatched', words: false }] } });
  const fix: Parameters<typeof judged>[1] = { code: 'fix', cause: 'shortfall', aspects: [], of: null };
  const run = (id: string, from: number, to: number, tokens: number) => ({
    id, agent: 'example', model: null, effort: null, task: 'T1', provider: 'example', session: null,
    live: false, started: epoch + from, ended: epoch + to, tokens: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 }, tallyEligible: false,
  });
  const unit = (id: string, log: TaskLog[], launches: ReturnType<typeof run>[] = [], child: TaskLog[] = []) => {
    const node: TaskNode = { internal: id, id, title: id, parent: 'P1', project: 'P1', kind: 'task',
      lifecycle: 'active', requested: true, state: 'done', hold: false, created: initial.at };
    const childId = id + '-child';
    return unitFacts(node, [id, childId], new Map([[id, summarizeTaskLog(log)], [childId, summarizeTaskLog(child)]]),
      new Map(), null, launches, new Map(), []);
  };
  const merge = unit('T1', [initial, ask('approve-merge', 2, 'accept'), answer('yes', 4, 'approve-merge', 'user', true),
    submit('ready', 70), event('merge', 'request_accepted', 90, { fromState: 'waiting' }), accepted]);
  const twice = unit('T2', [
    initial, ask('replace', 10, 'choose'), submit('first-report', 20), back('back-1', 30),
    event('withdrawn', 'question_withdrawn', 30, { questionId: 'replace', originCauseId: 'back-1' }),
    submit('second-report', 50), back('back-2', 60), submit('last-report', 100), accepted, back('post-acceptance', 130),
  ], [
    run('R1', 0, 20, 10), run('R2', 30, 50, 25), run('R3', 35, 65, 15), run('R4', 60, 90, 40),
    run('R5', 120, 130, 100),
  ], [ask('relay', 14, 'accept'), judged(answer('redo', 18, 'relay', 'relay', false), fix)]);
  const once = unit('T3', [
    initial, submit('report', 20), back('back', 40), ask('removed', 70, 'choose'),
    event('withdrawn', 'question_withdrawn', 80, { questionId: 'removed' }),
    event('follow-up', 'request_accepted', 90, { answers: 'removed' }), accepted,
  ], [run('R6', 41, 51, 20)]);
  const corrected = unit('T4', [initial, ask('revise', 10, 'accept'),
    judged(answer('fix', 20, 'revise', 'user', true), fix), submit('report', 70), accepted]);
  const zeroQuestion = unit('T5', [initial, submit('report', 20), accepted]);

  const day = '2026-03-08', head = makeHead(null, 'UTC', day, day, { from: day, to: day });
  const units = [merge, twice, once, corrected, zeroQuestion].map(value => ({ unit: value, day }));
  const facts: AnalysisFacts = { nodes: new Map(), units: new Map(), rootOf: new Map(), usageRootOf: new Map(),
    first: new Set(), activity: () => [] };
  const core = (await coreMetrics(head, units, facts, epoch + 120, new Slices())).counts.value;
  assert.deepEqual([core.accepted, core.withoutChoiceOrCorrection, core.corrected, core.sentBack, core.withoutQuestionsOneSubmission],
    [5, 2, 1, 2, 1]);
  assert.deepEqual([core.tokens.first.total, core.tokens.later.total, core.tokens.total.total], [30, 80, 110]);
  const rework = await reworkMetrics(head, units, new Slices());
  const { sendBacks, questions, recommendations } = rework;
  assert.deepEqual([sendBacks.all.tasks, sendBacks.all.events, sendBacks.afterAcceptance, sendBacks.buckets.noResubmission.tasks],
    [2, 3, 1, 1]);
  assert.deepEqual([sendBacks.frequency.multiple.tokens.total, sendBacks.frequency.multiple.aiMs.total,
    sendBacks.multipleTokenShare.value, sendBacks.all.tokens.perTask, sendBacks.all.aiMs.total], [80, 50, 0.8, 50, 60]);
  assert.deepEqual(sendBacks.frequency.zero, { tasks: 3, events: 0, tokens: { total: 0, perTask: 0 },
    aiMs: { total: 0, perTask: 0 }, elapsedMedianMs: null });
  assert.deepEqual(sendBacks.frequency.one, { tasks: 1, events: 1, tokens: { total: 20, perTask: 20 },
    aiMs: { total: 10, perTask: 10 }, elapsedMedianMs: 80 });
  assert.deepEqual(sendBacks.frequency.multiple, { tasks: 1, events: 2, tokens: { total: 80, perTask: 80 },
    aiMs: { total: 50, perTask: 50 }, elapsedMedianMs: 90 });
  assert.equal(sendBacks.buckets.once.tasks, 0);
  assert.deepEqual([rework.daily[0]!.sentBackOnce, rework.daily[0]!.sentBackMultiple], [1, 1]);
  const tokenList = await acceptedTaskDrilldown(head, analysisListInput.parse({
    from: day, to: day, view: 'drilldown', set: 'accepted', source: 'acceptance', facet: 'tokens',
  }), [once, twice], () => { throw new Error('Token lists must not compute waits'); }, { unitOf: () => undefined, costOf: () => null }, new Slices());
  assert.equal(tokenList.tab, 'tasks');
  if (tokenList.tab === 'tasks') {
    assert.deepEqual(tokenList.rows.map(row => row.tokens), [90, 20]);
    assert.equal(tokenList.matches, 2);
  }
  const costs = new Map([[once, 3], [twice, 7]]);
  const costList = await acceptedTaskDrilldown(head, analysisListInput.parse({
    from: day, to: day, view: 'drilldown', set: 'accepted', source: 'acceptance', facet: 'cost',
  }), [once, twice], () => { throw new Error('Cost lists must not compute waits'); },
  { unitOf: id => [once, twice].find(({ node }) => node.id === id), costOf: ({ unit }) => costs.get(unit!) ?? null }, new Slices());
  assert.deepEqual(costList.tab === 'tasks' && costList.rows.map(row => row.cost), [7, 3], 'the most costly first');
  assert.deepEqual([questions.closed, questions.normal, questions.replaced.questions, questions.withdrawn], [5, 1, 1, 1]);
  assert.deepEqual(questions.corrected, { questions: 2, tasks: 2, direct: 1, relayed: 1, unknownSource: 0, accept: 2, choose: 0 });
  assert.deepEqual(questions.response, { count: 3, medianMs: 4, within30Minutes: 3, within30MinutesMedianMs: 4 });
  assert.deepEqual([recommendations.identified.numerator, recommendations.identified.denominator,
    recommendations.all.denominator, recommendations.unidentified], [2, 2, 3, 1]);

  const following = '2026-03-09', windowHead = makeHead(null, 'UTC', following, day, { from: following, to: following });
  const rolling = await coreMetrics(windowHead, [
    { unit: merge, day }, { unit: zeroQuestion, day }, { unit: corrected, day: following },
  ], facts, epoch + 120, new Slices());
  assert.deepEqual(rolling.daily[0]!.rolling7.withoutCorrection, { numerator: 2, denominator: 3, value: 2 / 3 });

  const historical = unit('T6', [initial, ask('before-parts', 1, 'choose'),
    event('answered-without-parts', 'answered', 3, { questionId: 'before-parts' }), accepted], [], [
    ask('late-answer', 100, 'choose'), answer('late-yes', 121, 'late-answer', 'user', true),
    ask('late-replacement', 104, 'choose'), back('late-back', 122),
    event('late-withdrawal', 'question_withdrawn', 122, { questionId: 'late-replacement', originCauseId: 'late-back' }),
  ]);
  const withHistorical = await reworkMetrics(head, [{ unit: merge, day }, { unit: historical, day }], new Slices());
  const clues = new CluesSum();
  for (const task of [merge, historical]) clues.add(task, { away: 0, otherTasks: 0, thisTask: 0 });
  assert.deepEqual({
    responses: withHistorical.questions.response.count,
    open: withHistorical.questions.open,
    replaced: [clues.clues().questionsReplaced, withHistorical.questions.replaced.questions],
    recommendable: [clues.clues().answerItems.recommendable, withHistorical.recommendations.all.denominator],
    unmatched: withHistorical.recommendations.unidentified,
    rolling: withHistorical.daily[0]!.rolling7.all,
  }, {
    responses: 2, open: 2, replaced: [0, 0], recommendable: [1, 1], unmatched: 0,
    rolling: { numerator: 1, denominator: 1, value: 1 },
  });
});

test('a list of tasks comes most first by what is asked for, equals by the last to end, and those without it last', async () => {
  const task = (id: string, value: number | null, ended: string | null, cost: number | null) => ({ id, title: id, value, cost,
    unit: { outcome: { finishedAt: ended && `${ended}T00:00:00Z` } } as ListedTask['unit'] });
  const rows = [task('T2', 1, '2026-03-01', null), task('T10', 1, '2026-03-02', 5), task('T3', null, null, 9), task('T4', 1, '2026-03-01', 7)];
  const costOf = ({ unit }: Pick<ListedTask, 'unit'>) => rows.find(row => row.unit === unit)!.cost;
  const order = async (by?: 'value' | 'day' | 'cost') => (await orderTasks(rows, by, costOf, new Slices())).map(({ id }) => id);
  assert.deepEqual(await order(), ['T10', 'T2', 'T4', 'T3']);
  assert.deepEqual(await order('day'), ['T10', 'T2', 'T4', 'T3']);
  assert.deepEqual(await order('cost'), ['T3', 'T4', 'T10', 'T2']);
});
