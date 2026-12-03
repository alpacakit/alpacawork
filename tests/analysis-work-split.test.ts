import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TaskLog } from '@alpacawork/raw/task-log-schema';
import { recordedWorkSpan, splitRunOf, splitWork, stepContent, workSplit, type ChecklistEvent, type SplitRun, type Split } from '@alpacawork/backend/test-dist/analysis/work-split.js';
import { diagnose, globalComparison, itemFacts, reworkCauses, addItem, type CheckRow, type ItemFacts } from '@alpacawork/backend/test-dist/analysis/checks.js';
import { compareRework, groupCheckUses, laterRoundsCost, reviewsByRun, reworkUnits, unlinkedRework } from '@alpacawork/backend/test-dist/analysis/check-reads.js';
import { readCheckCatalog } from '@alpacawork/backend/test-dist/analysis/check-catalog-reads.js';
import { globalScope, type CatalogEvent } from '@alpacawork/backend/test-dist/control/check-catalog-state.js';
import { isContextHeavy, isReadHeavy } from '@alpacawork/backend/test-dist/analysis/findings.js';
import { EndedRunWork, type RunWork } from '@alpacawork/backend/test-dist/analysis/work-measures.js';
import { topRequestRows } from '@alpacawork/backend/test-dist/analysis/work-reads.js';
import type { Unit } from '@alpacawork/backend/test-dist/analysis/facts.js';
import { taskOutcome, userQuestions, type UserQuestion } from '@alpacawork/backend/test-dist/analysis/rules.js';
import type { TraceRecords, TraceRun, TraceStep } from '@alpacawork/backend/test-dist/analysis/timeline.js';
import type { RunRecord } from '@alpacawork/contract/run';
import { totalTokenCounters } from '@alpacawork/contract';
import { judged } from './helpers/result-decisions.ts';

const s = (seconds: number) => seconds * 1000;
const at = (seconds: number) => new Date(s(seconds)).toISOString();
const pin = { version: 1, generation: 0 };
const definition = (check?: string) => ({ text: 'Renders once', pass: 'No extra render', how: 'test' as const, path: null,
  source: check ? { kind: 'catalog' as const, check, project: 'P1', revision: 1, catalogRevision: 1 } : { kind: 'instruction' as const, id: null } });
let seq = 0;
const added = (item: number, second: number, run = 'R1', because: string | null = null, check?: string): ChecklistEvent =>
  ({ seq: ++seq, item, at: at(second), run, because, kind: 'added', detail: definition(check) });
const result = (kind: 'ok' | 'ng', item: number, second: number, fields: { run?: string; because?: string | null; generation?: number;
  via?: 'ok' | 'ng' | 'test' | 'result' | 'api'; trial?: [number, number] } = {}): ChecklistEvent => ({
  seq: ++seq, item, at: at(second), run: fields.run ?? 'R1', because: fields.because ?? null, kind, detail: {
    version: 1, generation: fields.generation ?? 0, receivedVersion: 1, receivedGeneration: fields.generation ?? 0, how: 'test',
    via: fields.via ?? kind, ...(fields.via === 'result' && { exitCode: kind === 'ok' ? 0 : 1 }), ...fields.trial && { exitCode: kind === 'ok' ? 0 : 1, trial: { id: crypto.randomUUID(), startedAt: at(fields.trial[0]),
      endedAt: at(fields.trial[1]), argv: ['pnpm', 'test'], commit: null, dirty: null, outputChars: 1200 } } },
});
const reopened = (item: number, second: number, because: string | null, generation = 0): ChecklistEvent =>
  ({ seq: ++seq, item, at: at(second), run: 'R1', because, kind: 'reopened', detail: { ...pin, generation } });

const run = (fields: Partial<SplitRun> = {}): SplitRun => ({ id: 'R1', task: 'T1', from: 0, to: s(100), review: [],
  steps: [{ id: 'read', from: s(10), to: s(30), content: 'read' }, { id: 'write', from: s(20), to: s(40), content: 'write' }],
  stepContent: new Map([['read', 'read'], ['write', 'write']]),
  usage: { evidence: null, run: null, includesEarlier: false }, ...fields });

const sum = (split: Split, pick: (cell: Split['cells'][number]) => boolean, key: 'ms' | 'tokens') =>
  split.cells.filter(pick).reduce((total, cell) => total + (key === 'ms' ? cell.ms : totalTokenCounters(cell.tokens)), 0);

test('every instant of a Run goes to one part and one content once, overlaps split equally', () => {
  const events = [added(1, 0), added(2, 0), result('ok', 1, 60, { via: 'test', trial: [50, 60] }), result('ng', 2, 70), result('ok', 2, 90, { generation: 1 })];
  const split = splitWork([run()], () => events);
  assert.equal(sum(split, () => true, 'ms'), s(100));
  assert.equal(split.totals.ms, s(100));
  assert.equal(sum(split, cell => cell.part === 'check', 'ms'), s(10));
  assert.equal(sum(split, cell => cell.part === 'fix', 'ms'), s(20));
  assert.equal(sum(split, cell => cell.part === 'work', 'ms'), s(70));
  assert.equal(sum(split, cell => cell.content === 'read', 'ms'), s(15));
  assert.equal(sum(split, cell => cell.content === 'write', 'ms'), s(15));
  assert.equal(sum(split, cell => cell.content === 'between', 'ms'), s(70));
  assert.deepEqual(split.items.get('T1\u00001'), { check: { ms: s(10), tokens: 0 }, fix: { ms: 0, tokens: 0 }, outputChars: 1200, shared: false });
  assert.deepEqual(split.items.get('T1\u00002')?.fix, { ms: s(20), tokens: 0 });
});

test('a review Run is checking, shared equally by the items it was asked to review', () => {
  const split = splitWork([run({ review: [{ item: 1, from: 0 }, { item: 2, from: 0 }], steps: null })], () => [added(1, 0), added(2, 0)]);
  assert.equal(sum(split, cell => cell.part === 'check' && cell.content === null, 'ms'), s(100));
  assert.deepEqual(split.items.get('T1\u00001'), { check: { ms: s(50), tokens: 0 }, fix: { ms: 0, tokens: 0 }, outputChars: 0, shared: true });
});

const observation = (id: string, second: number | null, tokens: number, stepIds: string[] = []) => ({
  unit: 'call' as const, id, parentId: null, time: second === null ? null : { at: at(second), source: 'provider' as const, since: null },
  counters: { input: tokens, cacheRead: 0, cacheWrite: 0, output: 0 }, final: true, scope: 'run' as const, reason: null, stepIds });
const usage = (input: number, observations: ReturnType<typeof observation>[] | null, includesEarlier = false, output = 0) => ({
  evidence: observations && { issues: [], observations }, run: { input, cacheRead: 0, cacheWrite: 0, output }, includesEarlier,
});

test('tokens use call time for parts and independent step IDs for contents', () => {
  const measured = usage(200, [observation('a', 15, 100, ['read']), observation('b', 75, 50), observation('c', null, 30, ['read'])]);
  const events = [added(2, 0), result('ng', 2, 70), result('ok', 2, 90, { generation: 1 })];
  const split = splitWork([run({ usage: measured, steps: null })], () => events);
  assert.deepEqual(split.totals.tokens.input, { total: 200, placed: 180, unallocated: 20, observedExcess: 0, unknownPlaced: 0, unknownUnallocated: 0 });
  assert.equal(sum(split, () => true, 'tokens'), 180);
  assert.equal(sum(split, cell => cell.part === 'work' && cell.content === 'read', 'tokens'), 100);
  assert.equal(sum(split, cell => cell.part === 'fix' && cell.content === 'between', 'tokens'), 50);
  assert.equal(sum(split, cell => cell.part === null && cell.content === 'read', 'tokens'), 30);
  assert.equal(split.items.get('T1\u00002')?.fix.tokens, 50);
});

test('one millisecond and one token remain one after equally splitting across two step types', () => {
  const split = splitWork([run({ to: 1, steps: [
    { id: 'read', from: 0, to: 1, content: 'read' }, { id: 'write', from: 0, to: 1, content: 'write' },
  ], usage: usage(1, [observation('a', 0, 1, ['read', 'write'])]) })], () => []);
  assert.equal(sum(split, () => true, 'ms'), 1);
  assert.equal(sum(split, () => true, 'tokens'), 1);
});

test('equal review shares add up to the checking row after rounding', () => {
  const split = splitWork([run({ to: 1, review: [{ item: 1, from: 0 }, { item: 2, from: 0 }],
    usage: usage(1, [observation('a', 0, 1, ['read', 'write'])]) })], () => [added(1, 0), added(2, 0)]);
  const costs = [...split.items.values()];
  assert.equal(costs.reduce((total, item) => total + item.check.ms, 0), 1);
  assert.equal(costs.reduce((total, item) => total + item.check.tokens, 0), 1);
  assert.ok(costs.every(item => item.shared));
});

test('counter overages never cancel shortages in another counter or Run', () => {
  const split = splitWork([run({ usage: usage(100, [observation('a', 1, 110, ['read'])], false, 10) }),
    run({ id: 'R2', usage: usage(10, []) }), run({ id: 'R3', usage: usage(80, [observation('b', 1, 7)], true) })], () => []);
  assert.equal(split.totals.observedRuns, 2);
  assert.equal(split.totals.unknownRuns, 1);
  assert.equal(split.totals.exceededRuns, 1);
  assert.deepEqual(split.totals.tokens.input, { total: 110, placed: 107, unallocated: 10, observedExcess: 10, unknownPlaced: 7, unknownUnallocated: 0 });
  assert.equal(split.totals.tokens.output.unallocated, 10);
  assert.equal(sum(split, () => true, 'tokens'), 107);
});

const log = (entries: Partial<TaskLog>[]): TaskLog[] => entries.map(entry => ({ actor: { kind: 'human' }, fromState: null, toState: null,
  title: null, description: null, ...entry }) as TaskLog);

test('a check OK at the submission a shortfall send-back answered, then NG, let it through; an NG with no send-back stopped one', () => {
  const back = judged(log([{ id: 'back', kind: 'review_sent_back', at: at(50) }])[0]!, { code: 'fix', cause: 'shortfall', aspects: [], of: 'first' }, { subjectLog: 'submission' });
  const initial = log([{ id: 'first', kind: 'request_accepted', at: at(0) }])[0]!;
  const more = log([{ id: 'more', kind: 'request_accepted', at: at(60), fromState: 'waiting' }])[0]!;
  const events = [added(1, 0, 'R1', 'first', 'K1'), added(2, 0, 'R1', 'first', 'K2'), added(3, 0, 'R1', 'first', 'K3'),
    result('ng', 3, 10, { because: 'first' }), result('ok', 3, 20, { generation: 1, via: 'test', trial: [15, 20] }),
    result('ok', 1, 30), result('ok', 2, 30),
    result('ng', 1, 55, { because: 'back' }), reopened(2, 55, 'back'), result('ng', 2, 57, { generation: 1 }),
    added(4, 61, 'R2', 'back', 'K4'), added(5, 62, 'R2', 'more')];
  const facts = itemFacts({ task: 'T1', events, causes: reworkCauses([[initial, back, more]], [{ id: 'back', kind: 'sendBack' }, { id: 'more', kind: 'atReview' }]),
    submissions: new Map([['submission', events[6]!.seq]]) });
  const by = new Map<number, ItemFacts>(facts.items.map(item => [item.item, item]));
  assert.equal(by.get(1)!.passed, 1);
  assert.equal(by.get(2)!.passed, 1);
  assert.equal(by.get(3)!.caught, 1);
  assert.equal(by.get(3)!.first, 'ng');
  assert.equal(by.get(3)!.canFail, true);
  const four = by.get(4)!, five = by.get(5)!;
  assert.deepEqual([four.addedFor, four.late, five.addedFor], ['missing', true, 'more']);
  assert.deepEqual([...facts.cited], ['first', 'back', 'more']);
});

test('the exact question frozen by the parent is used even after another submission', () => {
  const [answer] = log([{ id: 'back', kind: 'answered', questionId: 'parent-question', at: at(50) }]);
  const back = judged(answer!, { code: 'fix', cause: 'misread', aspects: [], of: 'answer' });
  const events = [added(1, 0), result('ok', 1, 10), reopened(1, 20, null),
    result('ng', 1, 60, { because: 'decision:back', generation: 1 }),
    result('ng', 1, 61, { because: 'back', generation: 2 })];
  const facts = itemFacts({ task: 'child', events, causes: reworkCauses([[back]], []),
    submissions: new Map([['parent-question', events[1]!.seq], ['later-question', events[2]!.seq]]) });
  assert.equal(facts.items[0]?.passed, 1);
});

test('stale results, unknown cause IDs, and a decision that changes the premise do not inflate outcomes', () => {
  const [answer, change] = log([{ id: 'back', kind: 'answered', questionId: 'question', at: at(5) },
    { id: 'change', kind: 'review_sent_back', at: at(8) }]);
  const records = [judged(answer!, { code: 'fix', cause: 'shortfall', aspects: [], of: 'question' }),
    judged(change!, { code: 'redo', cause: 'premise_changed', aspects: [], of: 'change' })];
  const events = [added(1, 0), result('ok', 1, 1), reopened(1, 6, 'back'),
    result('ng', 1, 7, { because: 'back' }), result('ok', 1, 8, { generation: 1 }),
    added(2, 9, 'R2', 'change'), result('ng', 2, 10, { because: 'missing-record' })];
  const facts = itemFacts({ task: 'child', events, causes: reworkCauses([records], []),
    submissions: new Map([['question', events[1]!.seq]]) });
  assert.equal(facts.items[0]?.passed, 0);
  assert.equal(facts.items[0]?.hadNg, false);
  assert.equal(facts.items[1]?.caught, 0);
  assert.equal(facts.items[1]?.addedFor, null);
  assert.equal(facts.unrelated, 2);
});

test('a descendant acceptance question contributes the same rework as the task analysis', () => {
  const [asked] = log([{ id: 'child-question', kind: 'asked', at: at(1), askedTo: null,
    decide: [{ decide_kind: 'accept' }] }]);
  const [closing, replaced] = log([{ id: 'withdrawn', kind: 'question_withdrawn', at: at(2), questionId: 'child-question',
    originCauseId: 'replacement' },
  { id: 'replacement', kind: 'request_accepted', at: at(2) }]);
  const child = [asked!, closing!, replaced!];
  const { rework } = taskOutcome([], 'doing', at(0), userQuestions(child));
  assert.deepEqual(rework, [{ id: 'replacement', kind: 'atReview' }]);
  const facts = itemFacts({ task: 'child', events: [added(1, 3, 'R2', 'replacement')],
    causes: reworkCauses([child], rework), submissions: new Map() });
  assert.equal(facts.items[0]?.addedFor, 'more');
  assert.ok(facts.cited.has('replacement'));
});

test('adding a check in response to an ordinary work answer is not added work at review', () => {
  const records = log([{ id: 'initial', kind: 'request_accepted', at: at(0) },
    { id: 'question', kind: 'asked', at: at(1), decide: [{ decide_kind: 'choose' }] },
    { id: 'answer', kind: 'answered', questionId: 'question', at: at(2) }]);
  const { rework } = taskOutcome(records, 'doing', at(0), userQuestions(records));
  const { items } = itemFacts({ task: 'example', events: [added(1, 3, 'R1', 'answer')],
    causes: reworkCauses([records], rework), submissions: new Map() });
  assert.deepEqual(rework, []);
  assert.equal(items[0]?.addedFor, null);
});

test('an NG citing the original instruction after an item was submitted OK is not caught before submission', () => {
  const records = log([{ id: 'initial', kind: 'request_accepted', at: at(0) }]);
  const selected = added(1, 1), ok = result('ok', 1, 2);
  const { items } = itemFacts({ task: 'example', events: [selected, ok,
    result('ng', 1, 3, { because: 'initial' }), added(2, 4), result('ng', 2, 5, { because: 'initial' })],
    causes: reworkCauses([records], []), submissions: new Map([['submission', ok.seq]]) });
  assert.deepEqual(items.map(item => item.caught), [0, 1]);
});

test('rework without a checklist counts from the first visible registration and within the request period', () => {
  const unit = (second: number, project = 'project-a') => {
    const entries = log([{ id: 'first', kind: 'request_accepted', at: at(second) },
      { id: 'later', kind: 'request_accepted', at: at(second + 1), fromState: 'waiting' }]);
    return { node: { project, requested: true }, outcome: taskOutcome(entries, 'doing', at(second)) } as Unit;
  };
  const unchecked = Array.from({ length: 12 }, (_, i) => unit(20 + i));
  const checked = unit(9), withCitation = unit(20);
  const units = reworkUnits([unit(9), unit(40), unit(20, 'project-b'), checked, withCitation, ...unchecked],
    new Set([checked]), project => project === 'project-a' ? at(10) : undefined, time => time >= s(10) && time < s(40));
  assert.deepEqual([...units], [checked, withCitation, ...unchecked]);
  assert.equal(unlinkedRework(units, new Map([[withCitation, new Set(['later'])]])), 13);
});

test('a Run reservation does not count and review starts on the executing Run when it takes a joined request', () => {
  const carrier = { id: 'R1', task: 'T1', requestId: 'initial', state: 'succeeded', started_at: at(0), ended_at: at(10),
    pids: { agent: 101 }, usage: null } as RunRecord;
  const joined = { ...carrier, id: 'R2', requestId: 'review', state: 'joined', into: carrier.id, ended_at: at(4) } as RunRecord;
  assert.equal(recordedWorkSpan({ ...carrier, pids: { agent: null, manager: 100 } }, s(10)), null);
  assert.equal(recordedWorkSpan(joined, s(10)), null);
  const review = reviewsByRun([carrier, joined], new Map([['review', [1]]]));
  const split = splitWork([run({ ...recordedWorkSpan(carrier, s(10))!, review: review.get(carrier.id)! })], () => [added(1, 0)]);
  assert.equal(sum(split, cell => cell.part === 'work', 'ms'), s(4));
  assert.equal(split.items.get('T1\u00001')?.check.ms, s(6));
});

test('untimed step records are usable and migrated checklist items are not checklist coverage', () => {
  const step = { id: 'read', n: 0, kind: 'read', tool: 'Read', line: 'file.txt', from: null } as TraceStep;
  const traced = { id: 'R1', task: 'T1', workSpan: { from: 0, to: s(10) }, steps: null, stepRecords: [step],
    summary: { tests: [] }, usage: usage(100, [observation('a', null, 100, ['read'])]) } as unknown as TraceRun;
  assert.equal(splitRunOf(traced, [])?.stepContent.get('read'), 'read');
  const migration = { ...added(1, 0), detail: { ...definition(), source: { kind: 'migration', original: 'Old condition' } } } as ChecklistEvent;
  const data = { runs: [traced], tasks: [{ id: 'T1' }], checklists: new Map([['T1', [migration]]]) } as unknown as TraceRecords;
  const work = workSplit(data, { from: 0, to: s(10) });
  assert.equal(work.checklist, false);
  assert.equal(work.runs.observed, 1);
  assert.equal(work.cells.find(cell => cell.part === null && cell.content === 'read')?.tokens.input, 100);
  assert.equal(workSplit({ ...data, runs: [{ ...traced, usage: usage(100, []) }] }, { from: 0, to: s(10) }).runs.observed, 0);
});

test('a wrapped checklist test is test work', () => {
  const step = { id: 'test', n: 0, kind: 'command', tool: 'Bash', line: 'alpacawork checklist test C1 -- pnpm test:quick',
    subagentSteps: 0, more: 0 } as TraceStep;
  assert.equal(stepContent(step, new Set()), 'test');
});

test('two tasks selecting different revisions of the same catalog check contribute to one row', () => {
  const catalogProject = 'catalog-project';
  const use = (id: string, project: string, revision: number) => {
    const copied = definition('K1');
    assert.equal(copied.source.kind, 'catalog');
    const [item] = itemFacts({ task: id, events: [{ seq: 1, item: 1, at: at(1), run: null, because: null, kind: 'added',
      detail: { ...copied, source: { ...copied.source, project: catalogProject, revision } } }], causes: new Map(), submissions: new Map() }).items;
    const unit = { outcome: taskOutcome([], 'doing', at(0)), log: [], asked: [], launches: [] } as Unit;
    return { task: { id, project }, item: item!, unit, cost: undefined };
  };
  const groups = groupCheckUses([use('first-task', 'first-project', 1), use('second-task', 'second-project', 2)], new Map());
  assert.deepEqual([...groups].map(([check, { row }]) => [check, row.uses, row.tasks]), [['K1', 2, 2]]);
  assert.deepEqual(groups.get('K1')?.uses.map(({ task, item }) => [task.project, item.definition.source]), [
    ['first-project', { kind: 'catalog', check: 'K1', project: catalogProject, revision: 1, catalogRevision: 1 }],
    ['second-project', { kind: 'catalog', check: 'K1', project: catalogProject, revision: 2, catalogRevision: 1 }],
  ]);
});

test('promotion groups the local checks and keeps late results on the selected definition', () => {
  const prior = new Map([
    ['K1', [{ from: 0, until: 10, check: 'K3' }]], ['K2', [{ from: 0, until: 11, check: 'K3' }]],
  ]);
  const use = (project: string, check: string, revision: number, global: boolean, kind: 'ok' | 'ng') => {
    const id = `${project}-${revision}`;
    const [item] = itemFacts({ task: id, causes: new Map(), submissions: new Map(), events: [
      { seq: 1, kind: 'added', at: at(global ? 15 : 1), item: 1, run: null, because: null,
        detail: { ...definition(check), source: { kind: 'catalog', check, project, revision, catalogRevision: revision,
          ...(global && { global: { check: 'K3', revision: 9 } }) } } },
      { ...result(kind, 1, 20), seq: 2 },
    ] }).items;
    const unit = { outcome: taskOutcome([], 'doing', at(0)), log: [], asked: [], launches: [] } as Unit;
    const cost = { check: { ms: 8, tokens: 4 }, fix: { ms: 20, tokens: 10 }, shared: false, outputChars: 0 };
    return { task: { id, project }, item: item!, unit, cost };
  };
  const groups = groupCheckUses([use('project-a', 'K1', 2, false, 'ng'), use('project-a', 'K1', 10, true, 'ok'),
    use('project-b', 'K2', 4, false, 'ok'), use('project-b', 'K2', 11, true, 'ng'),
    use('project-b', 'K2', 12, false, 'ok')], prior);
  assert.deepEqual([...groups].map(([check, { row }]) => [check, row.tasks]), [['K3', 4], ['K2', 1]]);
  const counts = (firstNg: number) => ({ uses: 1, firstNg, results: 1, passed: 0, cost: { ms: 8, tokens: 4 } });
  assert.deepEqual(globalComparison(groups.get('K3')!.uses).projects, [
    { project: 'project-a', before: counts(1), after: counts(0), passedAfterGlobal: false },
    { project: 'project-b', before: counts(0), after: counts(1), passedAfterGlobal: false },
  ]);
});

test('let-through diagnosis uses each project\'s rate and needs three uses of each definition', () => {
  const versions = (project: string, global: boolean, counts: number[]) => counts.map(passed => ({ task: { project }, cost: undefined,
    item: { task: 'task', item: 1, definition: { ...definition('K1'), source: { kind: 'catalog' as const, check: 'K1', project,
      revision: 1, catalogRevision: 1, ...(global && { global: { check: 'K2', revision: 2 } }) } }, addedAt: 0, lastAt: 0,
    late: false, addedFor: null, excluded: false, caught: 0, hadNg: passed > 0, passed, first: 'ok' as const, canFail: true } }));
  const compare = (project: string, before: number[], after: number[]) =>
    [...versions(project, false, before), ...versions(project, true, after)];
  const { projects } = globalComparison([
    ...compare('a', [0, 0, 0], [1, 0, 0]), ...compare('b', [0, 0], [1, 0, 0]), ...compare('c', [0, 0, 0], [1, 0]),
    ...compare('d', [1, 0, 0], [1, 0, 0, 1, 0, 0]), ...compare('e', [2, 0, 0], [1, 0, 0]),
  ]);
  assert.deepEqual(projects.map(({ project, passedAfterGlobal }) => [project, passedAfterGlobal]),
    [['a', true], ['b', false], ['c', false], ['d', false], ['e', false]]);
  const example = versions('a', true, [1])[0]!;
  const rows = new Map([['K2', addItem(undefined, example.item, undefined)]]);
  assert.deepEqual(diagnose(rows, new Set(['K2'])).get('K2'), ['passed-after-global', 'passed-through']);
});

function catalogFixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE check_catalog_events(seq INTEGER PRIMARY KEY, project_task_id TEXT, entry TEXT, kind TEXT, definition TEXT, at TEXT)');
  const insert = db.prepare('INSERT INTO check_catalog_events(project_task_id,entry,kind,definition,at) VALUES(?,?,?,?,?)');
  const record = (project: string | null, check: string, second: number, event: CatalogEvent) =>
    insert.run(project, check, event.kind, JSON.stringify(event.detail), at(second));
  const definition = { text: 'Verify the result', path: 'Quality', pass: 'Verified', when: 'Before submitting', how: 'self' as const, from: [] };
  const scopes = [globalScope, { id: 'project-a', uuid: 'area', name: 'Area' }];
  return { db, record, definition, scopes };
}

test('extending the period past a wording edit leaves the comparison at the registration date', () => {
  const { db, record, definition, scopes } = catalogFixture();
  const second = (day: string) => Date.parse(day + 'T00:00:00Z') / 1000;
  const added = second('2026-11-07'), edited = second('2026-11-19');
  try {
    record('area', 'K5', added, { kind: 'added', detail: definition });
    record('area', 'K5', edited, { kind: 'changed', detail: { ...definition, text: 'Updated result' } });
    const selection = { at: at(second('2026-11-12')), reworked: false };
    const project = [{ at: at(second('2026-11-06')), reworked: true }];
    for (const [end, wording] of [['2026-11-18', definition.text], ['2026-12-03', 'Updated result']] as const) {
      const { latest } = readCheckCatalog(db, scopes, date => date <= at(second(end)), new Set());
      const entry = latest.get('K5')!;
      assert.equal(entry.text, wording);
      assert.deepEqual(compareRework(entry.addedAt, [selection], project), { at: at(added),
        before: { scope: 'project', tasks: 1, reworked: 1 }, after: { scope: 'folder', tasks: 1, reworked: 0 } });
    }
  } finally { db.close(); }
});

test('an unused project check gets global wording changes only while its project follows the definition', () => {
  const { db, record, definition, scopes } = catalogFixture();
  try {
    record(null, 'K1', 21, { kind: 'added', detail: definition });
    record(null, 'K1', 24, { kind: 'changed', detail: definition });
    record('area', 'K2', 27, { kind: 'followed', detail: { global: 'K1', how: 'self', promoted: definition } });
    record(null, 'K1', 27.5, { kind: 'changed', detail: definition });
    record('area', 'K2', 28, { kind: 'unfollowed', detail: { global: 'K1' } });
    record(null, 'K1', 29, { kind: 'changed', detail: definition });
    const scoped = readCheckCatalog(db, scopes, () => true, new Set());
    assert.deepEqual(scoped.changes.map(change => [change.kind, change.at]),
      [['followed', at(27)], ['changed', at(27.5)], ['unfollowed', at(28)]]);
    assert.equal(readCheckCatalog(db, scopes, () => true, null).changes.length, 6);
  } finally { db.close(); }
});

test('a directly selected global check has catalog marks in a project without a follow', () => {
  const { db, record, definition, scopes } = catalogFixture();
  try {
    record(null, 'K1', 21, { kind: 'added', detail: definition });
    record(null, 'K2', 22, { kind: 'added', detail: definition });
    record(null, 'K1', 24, { kind: 'changed', detail: { ...definition, text: 'Updated result' } });
    record(null, 'K1', 26, { kind: 'deleted', detail: null });
    const used = new Set(['K1']);
    const marks = (end: number) => readCheckCatalog(db, scopes, date => date <= at(end), used)
      .changes.map(mark => [mark.check, mark.project, mark.kind, mark.at]);
    assert.deepEqual(marks(25), [['K1', null, 'added', at(21)], ['K1', null, 'changed', at(24)]]);
    assert.deepEqual(marks(26).at(-1), ['K1', null, 'deleted', at(26)]);
  } finally { db.close(); }
});

test('usage diagnoses share the Run findings thresholds for measured context and classified step time', () => {
  const context = { calls: 4, measuredCalls: 2, tokens: 20_000_000 };
  assert.equal(isContextHeavy(context), true);
  assert.equal(isContextHeavy({ ...context, tokens: context.tokens - 1 }), false);
  assert.equal(isContextHeavy({ ...context, measuredCalls: 0 }), false);
  assert.equal(isReadHeavy({ total: s(600), read: s(360) }), true);
  assert.equal(isReadHeavy({ total: s(600), read: s(360) - 1 }), false);
  assert.equal(isReadHeavy({ total: s(600) - 1, read: s(400) }), false);
});

test('workspace Run measurements survive other reads and are rebuilt after either record or file changes', async () => {
  const kept = new EndedRunWork();
  const run = { ended: 5 } as Unit['launches'][number];
  let measured = 0;
  const build = async (): Promise<RunWork> => {
    measured++;
    return { task: 'example', live: false, cells: new Map(), unknown: 0, findingFacts: {
      id: 'R1', placement: 'example', workSpan: null, timed: false,
      context: { calls: 1, measuredCalls: 1, tokens: measured },
      time: { total: 0, read: 0 }, reading: null, outputs: [],
    } };
  };
  const version = { files: 'original', since: null };
  const first = await kept.read(run, version, build);
  assert.equal(await kept.read(run, { ...version }, build), first);
  const changedRecord = await kept.read({ ...run }, version, build);
  assert.equal(changedRecord?.findingFacts.context.tokens, 2);
  const changedFiles = await kept.read(run, { ...version, files: 'new journal' }, build);
  assert.equal(changedFiles?.findingFacts.context.tokens, 3);
  assert.equal(await kept.get(run, { ...version, files: 'new journal' }), changedFiles);
});

test('the request remainder preserves totals and counts diagnoses below the top rows', () => {
  const groups = Array.from({ length: 53 }, (_, i) => ({
    launches: [{ task: i < 3 ? 'shared' : String(i), ms: i + 10 }], key: String(i), id: String(i), attribution: 'assigned' as const,
    calls: i + 2, measuredCalls: i + 1, tokens: i === 0 ? 19_000_000 : 20_000_000 + i, observedRuns: 1,
  }));
  const rows = topRequestRows(groups, items => ({
    launches: items.length, tasks: new Set(items.map(item => item.task)).size, runMs: items.reduce((sum, item) => sum + item.ms, 0),
    tokens: { input: items.length * 10, cache: 0, output: 0 }, tokensUnknown: 0, live: 0, newConversations: items.length,
  }), group => ({ label: group.key }));
  assert.equal(rows.length, 51);
  assert.equal(rows[0]?.key, '52');
  const rest = rows.at(-1)!;
  assert.deepEqual(rest.remainder, { rows: 3, contextHeavy: 2 });
  assert.equal(rest.counts.tasks, 1);
  assert.equal(rest.context?.meanTokens, (19_000_000 + 20_000_001 + 20_000_002) / 6);
  for (const key of ['calls', 'measuredCalls', 'tokens', 'observedRuns'] as const)
    assert.equal(rows.reduce((sum, row) => sum + row.context![key], 0), groups.reduce((sum, group) => sum + group[key], 0), key);
  assert.equal(rows.reduce((sum, row) => sum + row.counts.runMs, 0), groups.reduce((sum, group) => sum + group.launches[0]!.ms, 0));
  assert.equal(rows.reduce((sum, row) => sum + row.counts.tokens.input, 0), 530);
});

test('the before cohort uses the project only when the folder has no earlier tasks', () => {
  const cut = at(5), before = { at: at(1), reworked: true }, after = { at: at(7), reworked: false };
  assert.deepEqual(compareRework(cut, [after], [before, after]), { at: cut,
    before: { scope: 'project', tasks: 1, reworked: 1 }, after: { scope: 'folder', tasks: 1, reworked: 0 } });
  assert.deepEqual(compareRework(cut, [before, after], [before, { ...before, reworked: false }, after]).before,
    { scope: 'folder', tasks: 1, reworked: 1 });
});

test('later rounds count the whole elapsed time after the first review, including waiting', () => {
  const review = (from: number, to: number): UserQuestion => ({ id: String(from), from: s(from), to: s(to),
    accept: true, answered: true, replacedBy: null, replacedAt: null, parts: null, recommends: [] });
  const launch = (from: number, input: number): Unit['launches'][number] => ({ id: `R${from}`, task: 'T1', role: 'owner',
    agent: 'example', model: null, effort: null, provider: 'codex', session: null, tallyEligible: true,
    started: s(from), ended: s(from + 1), live: false, tokens: { input, cacheRead: 0, cacheWrite: 0, output: 0 } });
  const unit = { outcome: taskOutcome([], 'doing', at(0)), log: [], asked: [review(3, 5), review(12, 17)],
    launches: [launch(1, 20), launch(7, 3)] } as Unit;
  assert.deepEqual(laterRoundsCost([unit], s(20)), { ms: s(15), tokens: 3 });
});

test('a check gets what to fix from its own counts, most pressing first', () => {
  const row = (fields: Partial<CheckRow>): CheckRow => ({ ...addItem(undefined, { task: 'T1', item: 1, definition: definition('K1'), addedAt: 0,
    late: false, addedFor: null, excluded: false, caught: 0, hadNg: false, passed: 0, first: null, canFail: false, lastAt: 0 }, undefined), ...fields });
  const cost = (ms: number) => ({ check: { ms, tokens: 0 }, fix: { ms: 0, tokens: 0 }, outputChars: 0, shared: false });
  const found = diagnose(new Map([
    ['K1', row({ uses: 4, passed: 1, results: 4, firstNg: 3, cost: cost(4) })],
    ['K2', row({ uses: 3, late: 1, missing: 1, addedLate: 1, cost: cost(3) })],
    ['K3', row({ uses: 6, canFail: 6, results: 6, cost: cost(60) })],
    ['K4', row({ uses: 2, excluded: 2, cost: cost(2) })],
  ]));
  assert.deepEqual(found.get('K1'), ['passed-through', 'fails-first']);
  assert.deepEqual(found.get('K2'), []);
  assert.deepEqual(found.get('K3'), ['never-fails', 'costly']);
  assert.deepEqual(found.get('K4'), []);
});

test('an item added late for a shortfall counts once in the added-late diagnosis', () => {
  const cause = { kind: 'shortfall', record: 'back', submission: 'first-report' } as const;
  const events = [added(1, 0), added(2, 5, 'R2', 'back', 'K1')];
  const [initial, late] = itemFacts({ task: 'unit', events, causes: new Map([['back', cause]]),
    submissions: new Map([['first-report', events[0]!.seq]]) }).items;
  const row = addItem(addItem(addItem(undefined, initial!, undefined), initial!, undefined), late!, undefined);
  assert.deepEqual([row.late, row.missing, row.addedLate], [1, 1, 1]);
  assert.ok(!diagnose(new Map([['check', row]])).get('check')?.includes('added-late'));
});

test('a later NG or a manual API OK cannot make a check a never-fails candidate', () => {
  const events = [added(1, 0), result('ok', 1, 1, { via: 'api' }), added(2, 0),
    result('ok', 2, 1, { via: 'result' }), result('ng', 2, 2, { because: 'unresolved' })];
  const { items } = itemFacts({ task: 'unit', events, causes: new Map(), submissions: new Map() });
  assert.equal(items[0]?.canFail, false);
  assert.equal(items[1]?.hadNg, true);
  let row: CheckRow | undefined;
  for (let index = 0; index < 3; index++) row = addItem(row, items[1]!, undefined);
  assert.ok(!diagnose(new Map([['later', row!]])).get('later')?.includes('never-fails'));
});

test('costly uses the median of checking cost per use and excludes fixing', () => {
  const [item] = itemFacts({ task: 'unit', events: [added(1, 0)], causes: new Map(), submissions: new Map() }).items;
  const rows = new Map([3, 6, 24, 36].map((ms, index) => {
    const row = addItem(undefined, item!, { check: { ms, tokens: 0 }, fix: { ms: index === 2 ? 100 : 0, tokens: 0 },
      outputChars: 0, shared: false });
    row.uses = 3;
    return [String(index), row];
  }));
  const diagnoses = diagnose(rows);
  assert.deepEqual(diagnoses.get('3'), ['costly']);
  assert.deepEqual(diagnoses.get('2'), []);
});
