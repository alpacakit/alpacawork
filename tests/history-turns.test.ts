import { judged } from './helpers/result-decisions.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { answerPicks, compareHistoryEvents, historyCursor, historyEventKey, requestHeading, runningSinceOf, runUsage, runUsageSource, sumUsage, taskRunStatsSchema, taskTurnIndexSchema, taskTurnsInput, taskTurnsSchema, TURN_INDEX_PAGE_SIZE, type ChecklistRunContext, type TurnWork } from '@alpacawork/contract';
import { analysisTurnDetailSchema, analysisTurnsListSchema } from '@alpacawork/contract/analysis';
import { taskHistoryWindowSchema } from '@alpacawork/contract/control';
import { RUN_FILES, runFolder, type RunRecord } from '@alpacawork/contract/run';
import type { TaskActor, TaskLog } from '@alpacawork/raw';
import type { StoredPlacement, StoredRequest } from '@alpacawork/runs';
import { TallyParser } from '@alpacawork/backend/test-dist/agents/adapters/tally.js';
import { AnalysisTurnReader } from '@alpacawork/backend/test-dist/analysis/turn-reads.js';
import { checklistTimeline } from '@alpacawork/backend/test-dist/receiver/checklist-timeline.js';
import { historyRunStats } from '@alpacawork/backend/test-dist/receiver/history-run-stats.js';
import { historyTurnBoundaries } from '@alpacawork/backend/test-dist/receiver/history-turn-boundaries.js';
import { RunTallyCache } from '@alpacawork/backend/test-dist/receiver/history-turn-tallies.js';
import { reportWords } from '@alpacawork/backend/test-dist/receiver/history-turn-words.js';
import { affected } from '@alpacawork/backend/test-dist/receiver/screen-derive.js';
import { ProjectedHistory, type HistoryEvent } from '@alpacawork/backend/test-dist/receiver/task-reads.js';
import { inertFixtureLaunch } from './helpers/agent-stub.ts';
import { at, bundle, entry, FakeRecords, frame, pv } from './helpers/projection-read-fixture.ts';
import { coordinatorRecord, record } from './runs-fixtures.ts';

const human: TaskActor = { kind: 'human' };
const owner: TaskActor = { kind: 'placement', placementId: 'owner' };
const run = (id: string, task: string, placementId: string, requestId: string, from: number, to: number, extra: Partial<RunRecord> = {}) =>
  record(id, { task, placementId, requestId, created_at: at(from), started_at: at(from), ended_at: at(to),
    role: placementId.includes('worker') ? 'worker' : 'owner', state: 'succeeded', pids: { manager: null, agent: 100 }, ...extra });
const request = (id: string, taskId: string, placementId: string, n: number, author: TaskActor, runId: string | null,
  extra: Partial<StoredRequest> = {}): StoredRequest => ({ id, taskId, placementId, placementRevision: 1, taskHash: 'a'.repeat(64),
  waitCycleId: null, headRunId: null, aboutRunId: null, mode: 'new', purpose: 'instruction', body: 'Measure the release checklist.',
  author, submittedAt: at(n), deliveryState: 'queued', runId, ...extra });
const place = (taskId: string, id: string, endedAt: string | null = null): StoredPlacement =>
  ({ id, taskId, agentId: id, profileKey: 'fake', responsible: !id.includes('worker'), active: endedAt === null, revision: 1, startedAt: at(0), endedAt });
const report = (id: string, n: number, runId: string) => entry(id, n, { actor: owner, runId, fromState: 'doing', toState: 'done' });
const decision = (id: string, n: number, of: string, code: 'fix' | 'redo' | 'adopted'): TaskLog =>
  judged(entry(id, n, { actor: owner, kind: 'request_accepted' }), taken(of, code));
const taken = (of: string, code: 'fix' | 'redo' | 'adopted') => ({ of, code, cause: code === 'adopted' ? null : 'shortfall' as const, aspects: [] });

test('History groups linked instructions, keeps actionable records in view and opens a turn on an answer', () => {
  const event = (id: string, n: number, kind: HistoryEvent['kind'], extra: Partial<HistoryEvent> = {}): HistoryEvent =>
    ({ id, at: at(n), taskId: 'T2', kind, fromChild: false, by: null, title: '', summary: '', state: null, ...extra });
  const rows = [
    event('before', 0, 'comment', { author: { kind: 'owner', profileKey: 'fake' } }),
    event('words', 2, 'dialogue', { author: human, summary: 'I sent the work on.' }),
    event('instruction', 2, 'request', { author: { kind: 'main' }, message: 'words' }),
    event('more', 3, 'request', { author: human }),
    event('failure', 4, 'error', { fromChild: true }),
    event('member-stop', 4, 'run_end', { author: { kind: 'member', profileKey: 'fake' } }),
    event('waiting', 5, 'review', { author: { kind: 'owner', profileKey: 'fake' }, open: true }),
    event('question', 6, 'question', { author: { kind: 'owner', profileKey: 'fake' }, open: true, askedTo: 'user' }),
    event('answer', 7, 'answer', { author: human, answers: 'question' }),
    event('follow', 8, 'request', { author: { kind: 'main' }, answers: 'question' }),
    event('parent', 9, 'request', { author: { kind: 'parent', taskId: 'T1', profileKey: 'fake' } }),
    event('child-job', 10, 'report', { author: { kind: 'owner', profileKey: 'fake' }, fromChild: true, runId: 'R9' }),
    event('note', 11, 'comment'),
  ].sort(compareHistoryEvents);
  const turns = historyTurnBoundaries(rows);
  assert.deepEqual(turns.boundaries.map(turn => turn.key), ['before', 'words', 'answer']);
  assert.equal(turns.boundaries[0]?.beforeFirstAsk, true);
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.id, turns.parts.get(row)])), {
    before: { key: 'before', part: 'work' }, words: { key: 'words', part: 'ask' }, instruction: { key: 'words', part: 'covered' },
    more: { key: 'words', part: 'ask' }, failure: { key: 'words', part: 'notice' }, 'member-stop': { key: 'words', part: 'work' },
    waiting: { key: 'words', part: 'notice' },
    question: { key: 'words', part: 'result' }, answer: { key: 'answer', part: 'ask' }, follow: { key: 'answer', part: 'covered' },
    parent: { key: 'answer', part: 'ask' }, 'child-job': { key: 'answer', part: 'told' }, note: { key: 'answer', part: 'work' },
  });
  assert.equal(turns.boundaries.at(-1)?.result, null);
  for (const author of [{ kind: 'parent', taskId: 'T1', profileKey: 'fake' }, { kind: 'automation', automationId: 'A1', revision: 1, runNumber: 1 }] as const) {
    const asked = event('asked', 1, 'request', { author, recipient: { role: 'owner', profileKey: 'fake' } });
    assert.deepEqual(historyTurnBoundaries([asked]).parts.get(asked), { key: 'asked', part: 'ask' }, author.kind);
  }
});

test('the turn index pages by turn rather than by History records and addresses an unloaded report', async () => {
  const id = 'T2';
  const count = TURN_INDEX_PAGE_SIZE + 1;
  const requests = Array.from({ length: count }, (_, i) => request(`ask-${i}`, id, 'owner', 2 * i, human, `R${i + 1}`));
  const reports = requests.map((ask, i) => report(`result-${i}`, 2 * i + 1, ask.runId!));
  const outside = Array.from({ length: 86 }, (_, i) => entry(`external-${i}`, 2 * count + i));
  const task = { ...bundle(id, 'P1', [...reports, ...outside]), placements: [place(id, 'owner')], requests,
    runs: requests.map((ask, i) => run(ask.runId!, id, 'owner', ask.id, 2 * i, 2 * i + 1)) };
  const point = frame(new FakeRecords([bundle('P1'), task]));
  const history = new ProjectedHistory();
  const latest = history.read(point, id);
  assert.ok(!latest.events.some(event => event.id === reports.at(-1)!.id), 'the first History page ends above the latest result');
  const first = taskTurnIndexSchema.parse(await history.turnIndex(point, id));
  assert.deepEqual(Object.values(first.turns).map(turn => turn.number),
    Array.from({ length: TURN_INDEX_PAGE_SIZE }, (_, index) => count - index));
  assert.equal(first.nextBefore, 2);
  const older = taskTurnIndexSchema.parse(await history.turnIndex(point, id, first.nextBefore!));
  assert.deepEqual(Object.values(older.turns).map(turn => turn.number), [1]);
  assert.equal(older.nextBefore, null);
  const result = first.turns[requests.at(-1)!.id]!.result!;
  const widened = history.read(point, id, { mode: 'protect', since: result.cursor, protect: result.cursor });
  const reached = widened.events.at(-1)!;
  assert.equal(historyEventKey(reached), result.key);
  assert.equal(historyCursor(reached), result.cursor);
  assert.equal(reached.title, result.heading.text);
});

test('an answer that passes on your words stands under them, and each exchange is its own turn', () => {
  const event = (id: string, n: number, kind: HistoryEvent['kind'], extra: Partial<HistoryEvent> = {}): HistoryEvent =>
    ({ id, at: at(n), taskId: 'T2', kind, fromChild: false, by: null, title: '', summary: '', state: null, ...extra });
  const author = { kind: 'owner', profileKey: 'fake' } as const, main = { kind: 'main' } as const;
  const rows = [
    event('words', 1, 'dialogue', { author: human, summary: 'Sent.' }),
    event('instruction', 1, 'request', { author: main, message: 'words' }),
    event('first?', 3, 'question', { author, open: false, askedTo: 'user' }),
    event('reply', 5, 'dialogue', { author: human, summary: 'Passed on.' }),
    event('answer', 5, 'answer', { author: main, message: 'reply', answers: 'first?' }),
    event('next?', 7, 'question', { author, open: false, askedTo: 'user' }),
    event('again', 9, 'dialogue', { author: human, summary: 'Passed on.' }),
    event('answer-again', 9, 'answer', { author: main, message: 'again', answers: 'next?' }),
    event('done', 11, 'review', { author, open: true }),
    // A reply to the first question, after other turns have opened: new work, so a turn of its own.
    event('late', 13, 'request', { author: main, answers: 'first?' }),
  ].sort(compareHistoryEvents);
  const turns = historyTurnBoundaries(rows);
  assert.deepEqual(turns.boundaries.map(turn => [turn.key, turn.result?.id]), [['words', 'first?'], ['reply', 'next?'], ['again', 'done'], ['late', undefined]]);
  assert.deepEqual(['answer', 'answer-again', 'late'].map(id => turns.parts.get(rows.find(row => row.id === id)!)),
    [{ key: 'reply', part: 'ask' }, { key: 'again', part: 'ask' }, { key: 'late', part: 'ask' }]);
});

test('only words a record passed to the Task open or join a turn', () => {
  const said = (message: string): TaskActor => ({ kind: 'main', provider: 'claude', conversationId: 'space', message });
  const current = { ...bundle('T2', 'P1', [
    entry('retitled', 0, { kind: 'retitled', actor: said('before') }), report('reply', 3, 'R1'), report('done', 8, 'R2'),
  ]),
    dialogues: [
      { taskId: 'T2', messageId: 'before', at: at(0), words: 'Is this Task needed?', answer: 'Let us discuss it.' },
      { taskId: 'T2', messageId: 'first-words', at: at(1), words: 'Do the first.', answer: 'Started.' },
      { taskId: 'T2', messageId: 'aside', at: at(4), words: 'Just asking.', answer: 'Just answering.' },
      { taskId: 'T2', messageId: 'next-words', at: at(5), words: 'Do the next.', answer: 'Started next.' },
      { taskId: 'T2', messageId: 'again-aside', at: at(6), words: 'Thanks.', answer: 'Welcome.' },
    ],
    placements: [place('T2', 'owner')],
    requests: [request('start', 'T2', 'owner', 1, said('first-words'), 'R1'),
      request('later', 'T2', 'owner', 5, said('next-words'), 'R2')],
    runs: [run('R1', 'T2', 'owner', 'start', 1, 5), run('R2', 'T2', 'owner', 'later', 5, 9)] };
  class ScreenRecords extends FakeRecords {
    messageTasks(id?: string) { return current.dialogues.some(dialogue => dialogue.messageId === id) ? ['T2'] : []; }
    screenMessage(id: string) { return current.dialogues.some(dialogue => dialogue.messageId === id) ? { at: at(1), text: id } : undefined; }
  }
  const point = frame(new ScreenRecords([bundle('P1'), current as never]));
  const history = new ProjectedHistory();
  const page = taskHistoryWindowSchema.parse(history.read(point, 'T2'));
  assert.deepEqual(Object.keys(page.turns).sort(), ['first-words', 'next-words']);
  assert.deepEqual([page.turns['first-words']?.number, page.turns['next-words']?.number], [1, 2]);
  const projected = new Map(page.events.map(event => [event.id, event]));
  const prelude = projected.get('before');
  assert.deepEqual([prelude?.kind, prelude?.title, prelude?.summary], ['dialogue', 'Is this Task needed?', 'Let us discuss it.']);
  for (const id of ['before', 'retitled']) {
    assert.ok(projected.has(id));
    assert.equal(projected.get(id)?.turn, undefined);
  }
  assert.deepEqual(['aside', 'next-words', 'later', 'again-aside'].map(id => projected.get(id)?.turn), [
    { key: 'first-words', part: 'after' }, { key: 'next-words', part: 'ask' },
    { key: 'next-words', part: 'covered' }, { key: 'next-words', part: 'after' },
  ]);
  const before = historyTurnBoundaries([{ id: 'only-words', at: at(1), taskId: 'T2', kind: 'dialogue', fromChild: false,
    by: null, title: '', summary: '', state: null, author: human }]);
  assert.equal(before.boundaries.length, 0);
  assert.equal(before.parts.size, 0);
});

test("a turn lasts while the Task's own work for it goes on, with whatever was said meanwhile", () => {
  const event = (id: string, n: number, kind: HistoryEvent['kind'], extra: Partial<HistoryEvent> = {}): HistoryEvent =>
    ({ id, at: at(n), taskId: 'T2', kind, fromChild: false, by: null, title: '', summary: '', state: null, ...extra });
  const main = { kind: 'main' } as const;
  const rows = [
    event('words', 1, 'dialogue', { author: human, summary: 'Sent.' }),
    event('instruction', 1, 'request', { author: main, message: 'words' }),
    // Said to the Coordinator while the Task works: the reply is not the Task's answer.
    event('pause', 3, 'dialogue', { author: human, summary: 'Held.' }),
    event('held', 3, 'changed', { author: main, message: 'pause' }),
    event('resume', 5, 'dialogue', { author: human, summary: 'Resumed.' }),
    event('resumed', 5, 'changed', { author: main, message: 'resume' }),
    // The Run resumed on the first instruction asks the user.
    event('asked', 7, 'question', { author: { kind: 'owner', profileKey: 'fake' }, open: true, askedTo: 'user', runId: 'R2' }),
    event('next', 9, 'dialogue', { author: human, summary: 'Noted.' }),
  ].sort(compareHistoryEvents);
  const causes = { requests: new Map(), runs: new Map(), creator: new Map(), requestOf: () => undefined,
    givenTo: (run: string) => run === 'R2' ? [{ request: 'instruction', at: at(1) }] : undefined };
  const turns = historyTurnBoundaries(rows, causes as never);
  assert.deepEqual(turns.boundaries.map(turn => [turn.key, turn.result?.id]), [['words', 'asked']]);
  assert.deepEqual(rows.map(row => turns.parts.get(row)?.key), Array(rows.length).fill('words'));
  assert.deepEqual(turns.parts.get(rows.find(row => row.id === 'next')!), { key: 'words', part: 'after' });
  // Before it answers, what the resumed Run says already keeps the turn open; a child's report does not.
  const working = [...rows.filter(row => row.id !== 'asked' && row.id !== 'next'),
    event('progress', 6, 'comment', { author: { kind: 'owner', profileKey: 'fake' }, runId: 'R2' })].sort(compareHistoryEvents);
  assert.deepEqual(historyTurnBoundaries(working, causes as never).boundaries.map(turn => turn.key), ['words']);
  const child = [...rows.filter(row => row.id !== 'asked' && row.id !== 'next'),
    event('child', 6, 'report', { author: { kind: 'owner', profileKey: 'fake' }, fromChild: true, runId: 'R2' })].sort(compareHistoryEvents);
  assert.deepEqual(historyTurnBoundaries(child, causes as never).boundaries.map(turn => turn.key), ['words']);
  // An earlier answer is no longer what the turn ended with, whether or not the Coordinator replied in between.
  const twice = [...rows.filter(row => row.id !== 'next'),
    event('first', 2, 'question', { author: { kind: 'owner', profileKey: 'fake' }, open: true, askedTo: 'user', runId: 'R2' })].sort(compareHistoryEvents);
  const again = historyTurnBoundaries(twice, causes as never);
  assert.deepEqual([again.boundaries.map(turn => [turn.key, turn.result?.id]), again.parts.get(twice.find(row => row.id === 'first')!)],
    [[['words', 'asked']], { key: 'words', part: 'notice' }]);
  // A reply that joins the turn does not take the place of the Task's open question as what it ended with.
  const asked = [...rows.filter(row => !['pause', 'held', 'asked', 'next'].includes(row.id)),
    event('progress', 9, 'comment', { author: { kind: 'owner', profileKey: 'fake' }, runId: 'R2' })].map(row => row.id === 'resume' ? event('first', 3, 'question',
    { author: { kind: 'owner', profileKey: 'fake' }, open: true, askedTo: 'user', runId: 'R2' }) : row.id === 'resumed' ? event('chat', 5, 'dialogue', { author: human, summary: 'Noted.' }) : row)
    .sort(compareHistoryEvents);
  assert.deepEqual(historyTurnBoundaries(asked, causes as never).boundaries.map(turn => [turn.key, turn.result?.id]), [['words', 'first']]);
});

test('a recorded send-back follows its linked instructions through repeated corrections, failure and release', async t => {
  const root = mkdtempSync(join(tmpdir(), 'history-turn-verdict-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const corrections = [decision('w2', 8, 'w1', 'fix'), decision('w3', 12, 'w2', 'redo')];
  const ask = request('start', 'T2', 'owner', 1, human, 'R1');
  const first = request('w1', 'T2', 'worker', 4, owner, 'R2');
  const fix = request('w2', 'T2', 'worker', 8, owner, 'R3');
  const redo = request('w3', 'T2', 'worker', 12, owner, 'R4');
  const records = [run('R1', 'T2', 'owner', 'start', 1, 21), run('R2', 'T2', 'worker', 'w1', 4, 6),
    run('R3', 'T2', 'worker', 'w2', 8, 10, { newConversation: { because: 'asked' } }), run('R4', 'T2', 'worker', 'w3', 12, 14)];
  const tallies = new RunTallyCache(root);
  const read = async (mode: 'adopted' | 'failed' | 'released' | 'continue' | 'later', lastRun?: Partial<RunRecord>) => {
    const released = mode === 'released';
    const finalJudgments = mode === 'continue' ? [
      judged(entry('then', 16, { actor: owner, kind: 'request_accepted' }),
        { of: 'w3', code: 'continue', cause: null, aspects: [] }),
    ] : mode === 'later' ? [
      entry('asked', 13, { kind: 'asked', actor: { kind: 'placement', placementId: 'worker' }, runId: 'R4',
        askedTo: null, title: 'Use the revision?', description: 'Decide whether to use the revision.', decide: [{ decide_kind: 'accept' }] }),
      judged(entry('then', 16, { actor: human, kind: 'answered', questionId: 'asked' }),
        { of: 'R4', code: 'later', cause: null, aspects: [] }),
    ] : [decision('then', 16, 'w3', 'adopted')];
    const home = bundle('T2', 'P1', [...corrections, ...(released ? [entry('release', 11, { kind: 'placement_changed',
      placementId: 'worker', placementEffect: 'released', actor: owner })] : []), ...finalJudgments, report('done', 20, 'R1')]);
    const current = { ...home, placements: [place('T2', 'owner'), place('T2', 'worker', released ? at(11) : null)],
      runs: released ? [...records.slice(0, 2), ...(lastRun ? [{ ...records[2]!, ...lastRun }] : [])]
        : lastRun ? [...records.slice(0, 3), { ...records[3]!, ...lastRun }] : records,
      requests: released ? [ask, first, lastRun ? fix : { ...fix, runId: null }] : [ask, first, fix, redo] };
    const history = new ProjectedHistory(), point = frame(new FakeRecords([bundle('P1'), current]));
    const page = taskHistoryWindowSchema.parse(history.read(point, 'T2'));
    const work = taskTurnsSchema.parse(await history.work(point, 'T2', ['start'], tallies)).turns.start!;
    assert.equal(page.turns.start?.version, work.version);
    assert.equal(page.turns.start?.tokens, work.tokens);
    assert.equal(page.turns.start?.seats, work.seats.filter(seat => ['owner', 'member'].includes(seat.role)).length);
    return work.jobs;
  };
  const adopted = await read('adopted');
  const firstJob = adopted.find(job => job.id === 'w1')!;
  assert.deepEqual(firstJob.verdicts, [{ code: 'fix', cause: 'shortfall', aspects: [], note: null, at: at(8), by: 'asker', origin: 'request',
    next: { end: 'sentBack', at: at(12), job: 'w2', later: false, last: { end: 'adopted', at: at(16) } } }]);
  assert.deepEqual(adopted.find(job => job.id === 'w2')?.request?.again, { at: at(6), job: 'w1' });
  assert.deepEqual(adopted.find(job => job.id === 'w2')?.conversation, [{ at: at(8), change: { change: 'new', because: 'asked' } }]);
  const failed = await read('failed', { state: 'failed' });
  assert.equal(failed.find(job => job.id === 'w3')?.report?.failure?.reason, 'failed');
  assert.deepEqual(failed.find(job => job.id === 'w3')?.verdicts, []);
  assert.equal(failed.find(job => job.id === 'w1')?.verdicts[0]?.next?.last.end, 'failed');
  assert.deepEqual((await read('released')).find(job => job.id === 'w1')?.verdicts[0]?.next?.last,
    { end: 'interrupted', at: at(11), interruption: { kind: 'cancelled' } });
  const released = await read('released', { state: 'running', ended_at: null });
  const interruption = { kind: 'stopped', by: 'self', started: true, replaced: false };
  assert.deepEqual(released.find(job => job.id === 'w1')?.verdicts[0]?.next?.last,
    { end: 'interrupted', at: at(11), interruption });
  assert.deepEqual(released.find(job => job.id === 'w2')?.ending, { run: 'R3', at: at(11), outcome: interruption });
  for (const kind of ['stopped', 'timeout', 'launch', 'limit'] as const) {
    const fields: Partial<RunRecord> = kind === 'stopped' ? { state: 'cancelled', reason: 'stopped' }
      : kind === 'limit' ? { state: 'failed', reason: 'exit', availability: { cause: 'weekly_limit' } }
      : { state: 'failed', reason: kind };
    const jobs = await read('failed', fields);
    const end = jobs.find(job => job.id === 'w1')?.verdicts[0]?.next?.last;
    assert.equal(end?.end, 'interrupted');
    assert.equal(end?.end === 'interrupted' && end.interruption.kind, kind);
  }
  for (const code of ['continue', 'later'] as const) {
    const jobs = await read(code);
    assert.ok(jobs.find(job => job.id === 'w3')?.verdicts.some(verdict => verdict.code === code));
    assert.deepEqual(jobs.find(job => job.id === 'w1')?.verdicts[0]?.next?.last, { end: 'reported', at: at(14) });
  }
});

test('a Run woken by a return goes on with what was asked last, and the work it had sent stays where it was sent', async () => {
  const home = bundle('T2', 'P1', [entry('asked', 6, { kind: 'asked', actor: owner, askedTo: null, title: 'Which?', runId: 'R1', decide: [{ decide_kind: 'choose', decide_question: 'Which?' }] }),
    entry('answer', 8, { kind: 'answered', actor: human, questionId: 'asked' })]);
  const current = { ...home, placements: [place('T2', 'owner'), place('T2', 'worker')],
    requests: [request('start', 'T2', 'owner', 1, human, 'R1'), request('w1', 'T2', 'worker', 4, owner, 'R2'),
      request('more', 'T2', 'owner', 9, human, 'R3', { answersQuestion: 'asked' } as Partial<StoredRequest>), request('wake', 'T2', 'owner', 13, owner, 'R4', { purpose: 'return_continuation' })],
    runs: [run('R1', 'T2', 'owner', 'start', 1, 7), run('R2', 'T2', 'worker', 'w1', 4, 12, { caller: { run: 'R1' } }), run('R3', 'T2', 'owner', 'more', 9, 11), run('R4', 'T2', 'owner', 'wake', 13, 15)],
    returns: [{ id: 'ret', requestId: 'w1', outcome: 'succeeded', toTaskId: 'T2', boundaryRunId: 'R2', causeLogId: null, holdReason: null, holdProblemReason: null, createdAt: at(12),
      deliveries: [{ wakeRequestId: 'wake', reservedAt: at(13), receivedAt: at(13), consumedAt: at(15), releasedAt: null, releaseReason: null }], resolution: null }] };
  const history = new ProjectedHistory(), point = frame(new FakeRecords([bundle('P1'), current as never]));
  const keys = [...new Set(history.read(point, 'T2').events.map(event => event.turn!.key))];
  const { turns } = await history.work(point, 'T2', keys, new RunTallyCache('/none', (async () => null) as never));
  assert.deepEqual(turns.start?.working.map(span => [span.run, span.placement, span.from]),
    [['R1', 'owner', at(1)], ['R2', 'worker', at(4)]]);
  assert.deepEqual(turns.start?.jobs.map(job => job.id), ['w1']);
  assert.deepEqual(turns.answer?.working.map(span => span.from), [at(9), at(13)]);
});

test('a grandchild launch and a new tally invalidate only the work that can change', async t => {
  const root = mkdtempSync(join(tmpdir(), 'history-turn-version-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const task = { ...bundle('T2', 'P1', [report('first', 8, 'R1')]), placements: [place('T2', 'owner')],
    requests: [request('q1', 'T2', 'owner', 1, human, 'R1'), request('q2', 'T2', 'owner', 10, human, 'R2')],
    runs: [run('R1', 'T2', 'owner', 'q1', 1, 8), run('R2', 'T2', 'owner', 'q2', 10, 20)] };
  const child = { ...bundle('T3', 'T2'), placements: [place('T3', 'child')],
    requests: [request('q3', 'T3', 'child', 11, owner, 'R3')], runs: [run('R3', 'T3', 'child', 'q3', 11, 18, { caller: { run: 'R2' } })] };
  const req = request('q4', 'T4', 'grand-worker', 12, { kind: 'placement', placementId: 'child' }, 'R4',
    { body: '## Goal —\n- **Done?** Check the grandchild first.' });
  const grandchild = { ...bundle('T4', 'T3'), placements: [place('T4', 'grand-worker')], requests: [req] };
  const queued = run('R4', 'T4', 'grand-worker', 'q4', 12, 16, { state: 'queued', started_at: null, ended_at: null, caller: { run: 'R3' },
    pids: { manager: null, agent: null } });
  class Records extends FakeRecords {
    private readonly ready: boolean;
    constructor(ready: boolean, version: number, run: RunRecord) {
      super([bundle('P1'), task, child, { ...grandchild, runs: [run] }], pv(version));
      this.ready = ready;
    }
    tallyReady(id: string) { return id === 'R4' && this.ready; }
  }
  const v1 = new Records(false, 1, queued);
  const v2 = new Records(false, 2, { ...queued, state: 'running', started_at: at(13), pids: { manager: 99, agent: 100 } });
  const v3 = new Records(false, 3, { ...queued, state: 'succeeded', started_at: at(13), ended_at: at(16), pids: { manager: null, agent: 100 },
    compactions: [{ at: at(14), beforeTokens: 1000, afterTokens: 500, windowTokens: null }] });
  const v4 = new Records(true, 4, v3.run('R4') as RunRecord);
  const rows = { before: () => undefined, after: () => undefined };
  const scope = affected({ keys: [{ kind: 'run', id: 'R4' }], before: v1, after: v2, owners: new Set(['T4']) }, rows);
  assert.ok(scope.tasks.get('T2')?.has('history'));
  const ready = affected({ keys: [{ kind: 'tally', id: 'R4' }], before: v3, after: v4, owners: new Set() }, rows);
  assert.ok(ready.tasks.get('T2')?.has('history'));
  const history = new ProjectedHistory(), cache = new RunTallyCache(root);
  const point = (records: FakeRecords) => frame(records, { requiredPv: { view: {}, files: {}, history: { T2: records.pv }, page: {}, search: {} } });
  const before = history.read(point(v1), 'T2').turns;
  const running = history.read(point(v2), 'T2').turns;
  const ended = history.read(point(v3), 'T2').turns;
  assert.equal(before.q1?.version, running.q1?.version);
  assert.equal(before.q1?.version, ended.q1?.version);
  assert.notEqual(before.q2?.version, running.q2?.version);
  assert.notEqual(running.q2?.version, ended.q2?.version);
  const missing = (await history.work(point(v3), 'T2', ['q2'], cache)).turns.q2!;
  assert.deepEqual(missing.seats.find(seat => seat.role === 'child')?.skills, []);
  const folder = runFolder(root, 'R4');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, RUN_FILES.tally), JSON.stringify({ ...new TallyParser('codex', 'fake', null).finish('complete'),
    skills: { inspect: { call: 0, read: 2 } }, mcp: { 'docs:read': 3, 'docs:list': 1 } }));
  const collected = history.read(point(v4), 'T2').turns;
  assert.equal(collected.q1?.version, ended.q1?.version);
  assert.notEqual(collected.q2?.version, ended.q2?.version);
  const work = (await history.work(point(v4), 'T2', ['q2', 'not-a-turn'], cache)).turns;
  assert.equal(work.q2?.version, collected.q2?.version);
  assert.equal(work['not-a-turn'], undefined);
  // The work below a child is the child's: its line counts it, and nothing of who did it is listed.
  assert.deepEqual(work.q2?.seats.filter(seat => seat.role !== 'user').map(seat => [seat.role, seat.task]), [['owner', 'T2'], ['child', 'T3']]);
  assert.equal(work.q2?.jobs.some(job => job.id === 'q4'), false);
  const line = work.q2?.seats.find(seat => seat.role === 'child');
  assert.equal(line?.aim, child.task.meta.title);
  assert.deepEqual(line?.skills, ['inspect']);
  assert.deepEqual(line?.mcp, [{ name: 'docs', calls: 4 }]);
  rmSync(join(folder, RUN_FILES.tally));
  assert.deepEqual((await history.work(point(v4), 'T2', ['q2'], cache)).turns.q2, work.q2, 'the completed tally is held');
  // The figures change once a witnessed Run starts, once it ends, and once its tally arrives.
  const figures = [v1, v2, v3, v4].map(records => history.read(point(records), 'T2').figures!);
  assert.equal(new Set(figures.map(each => each.self)).size, 1);
  assert.notEqual(figures[0]!.subtree, figures[1]!.subtree);
  assert.notEqual(figures[1]!.subtree, figures[2]!.subtree);
  assert.notEqual(figures[2]!.subtree, figures[3]!.subtree);
  const liveSubtree = taskRunStatsSchema.parse(await historyRunStats(v2, 'T2', 'subtree', cache));
  assert.equal(liveSubtree.runs, 4);
  assert.deepEqual(liveSubtree.runningSince, [Date.parse(at(13))]);
  assert.equal(liveSubtree.tokens, null);
  assert.equal(liveSubtree.tokensUnknown, 3);
  assert.equal(liveSubtree.usesUnknown, 3);
  const own = taskRunStatsSchema.parse(await historyRunStats(v4, 'T2', 'self', cache));
  const subtree = taskRunStatsSchema.parse(await historyRunStats(v4, 'T2', 'subtree', cache));
  assert.equal(own.runs, 2);
  assert.equal(own.tokens, null);
  assert.deepEqual(own.runningSince, []);
  assert.equal(subtree.runs, 4);
  assert.equal(subtree.tokens, null);
  assert.deepEqual(subtree.runningSince, []);
  assert.equal(subtree.tokensUnknown, 4);
  assert.equal(subtree.usesUnknown, 3);
  assert.deepEqual(subtree.skills, [{ name: 'inspect', calls: 1 }]);
  assert.deepEqual(subtree.mcp, [{ name: 'docs', calls: 4 }]);
  const childMemberRow = subtree.models.find(row => row.role === 'childMember');
  assert.deepEqual(childMemberRow?.words, ['Done? Check the grandchild first.']);
  assert.equal(childMemberRow?.tokens, null);
  assert.equal(childMemberRow?.output, null);
  const marked = { ...child, task: { ...child.task, meta: { ...child.task.meta, log: [decision('recorded-later', 28, 'q4', 'adopted')] } } };
  const v5 = new Records(true, 5, v3.run('R4') as RunRecord);
  v5.bundles.set('T3', marked);
  const late = history.read(point(v5), 'T2').turns;
  assert.equal(late.q1?.version, collected.q1?.version);
  assert.notEqual(late.q2?.version, collected.q2?.version);
});

test('the coordinator’s execution is read directly from the linked message and excluded from the reserved row count', async t => {
  const root = mkdtempSync(join(tmpdir(), 'history-turn-coordinator-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main: TaskActor = { kind: 'main', provider: 'codex', conversationId: 'space', message: 'screen-message' };
  const counters = { input: 9, output: 7, cacheRead: 3, cacheWrite: 0 };
  const execution = coordinatorRecord('R70', { state: 'succeeded', created_at: at(1), started_at: at(2), ended_at: at(3),
    pids: { manager: null, agent: 100 }, usage: { conversation: null, run: counters, includesEarlier: false } });
  class Records extends FakeRecords {
    override coordinatorRun(message?: string) {
      return message === 'screen-message' ? { agent: execution.agent, modelId: null, effort: null, execution } : undefined;
    }
  }
  const task = { ...bundle('T2'), dialogues: [{ taskId: 'T2', messageId: 'screen-message', at: at(1), words: 'Please measure.', answer: 'I sent it.' }],
    placements: [place('T2', 'owner')], requests: [request('q1', 'T2', 'owner', 2, main, 'R1')],
    runs: [run('R1', 'T2', 'owner', 'q1', 2, 5)] };
  const folder = runFolder(root, execution.id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, RUN_FILES.tally), JSON.stringify({ ...new TallyParser('codex', 'fake', null).finish('complete'),
    skills: { inspect: { call: 1, read: 0 } } }));
  const point = frame(new Records([bundle('P1'), task])), history = new ProjectedHistory();
  const page = taskHistoryWindowSchema.parse(history.read(point, 'T2'));
  const work = taskTurnsSchema.parse(await history.work(point, 'T2', ['screen-message'], new RunTallyCache(root))).turns['screen-message']!;
  assert.equal(page.turns['screen-message']?.seats, 1);
  assert.deepEqual(work.seats.filter(seat => seat.role === 'coordinator').map(({ agents, ms, tokens, skills }) => ({ agents, ms, tokens, skills })),
    [{ agents: 1, ms: 1000, tokens: 19, skills: ['inspect'] }]);
  const usage = work.jobs.find(job => job.id === execution.id);
  assert.equal(usage?.at, at(2));
  assert.deepEqual(usage?.skills, ['inspect']);
  // Shown elsewhere: the request it made stays, its message's execution does not.
  const elsewhere = frame(new Records([bundle('P1'), { ...task, dialogues: [] }]));
  const left = Object.values(taskTurnsSchema.parse(await new ProjectedHistory().work(elsewhere, 'T2', ['q1'], new RunTallyCache(root))).turns)[0]!;
  assert.equal(left.jobs.some(job => job.id === execution.id), false);
  assert.equal(taskTurnsInput.safeParse({ task: 'T2', turns: Array.from({ length: 13 }, (_, index) => `key-${index}`).join(',') }).success, false);
});

test('a request heading is its first line across the supported languages', () => {
  const examples = [
    ['## 依頼\n確認は不要です。履歴のサイズを計測してください。', '確認は不要です。履歴のサイズを計測してください。'],
    ['Thank you!\nMeasure the response time. Keep the data.', 'Thank you!'],
    ['Please do the following:\n- Verify the run tally.', 'Please do the following:'],
    ['\n> 1. ### **Measure** [History](/history) ###', 'Measure History'],
    ['- **Measure _History_ and check `[a](b)`**', 'Measure History and check [a](b)'],
    ['## Goal — ###\nT42（History）\n- Clean up the export. Keep the log.', 'Clean up the export. Keep the log.'],
    ['[alpacawork] Request for task\nT42（History） P1（App） Fix the export.', 'Fix the export.'],
    ['## 目標：\n调整 **历史记录**。保留原始数据。', '调整 历史记录。保留原始数据。'],
    ['## 简介\n## 委托：\n备份记录。', '备份记录。'],
    ['**Solicitud:**\n- _Revisa_ los [registros](/logs).', 'Revisa los registros.'],
    ['## Solicitação —\n1) **Reduza** a espera.', 'Reduza a espera.'],
    ['## Goal: Fix the export', 'Goal: Fix the export'],
    ['Ask Mr. Smith to keep file_name.', 'Ask Mr. Smith to keep file_name.'],
    ['1. 中、2. 外', '中、2. 外'],
    ['2026. 12. 1 に直す', '2026. 12. 1 に直す'],
    ['```npm test``` を直す', 'npm test を直す'],
    ['```ts\nconst size = 1;\n```', 'const size = 1;'],
    [`Ask Mr. Smith to measure it. ${'Keep the log. '.repeat(20)}`, 'Ask Mr. Smith to measure it.'],
    ['背景：\nRequest —', ''],
  ];
  for (const [body, words] of examples) assert.equal(requestHeading(body!).words, words, body);
  assert.deepEqual(requestHeading('  Fix the export.  \n'), { words: 'Fix the export.', more: false });
  assert.deepEqual(requestHeading('Fix the export.\nKeep the log.'), { words: 'Fix the export.', more: true });
  // A pasted line as long as a request may be is read in no time.
  const started = performance.now();
  for (const line of [`# a${' '.repeat(150_000)}b`, `依頼 ${': '.repeat(75_000)}x`, '['.repeat(150_000), '`'.repeat(150_000), '*a'.repeat(75_000)]) requestHeading(line);
  assert.ok(performance.now() - started < 1000);
});

test('reply headings still distinguish verification from the result', () => {
  assert.equal(reportWords('案を点検しました。編集はしていません。\n\n## 案の穴（重い順）\n\n**1. 一から作ろうとしている**\n- どこで').words, '案の穴（重い順）: 一から作ろうとしている');
  assert.equal(reportWords('## Summary\nI verified the fixture.\nThe history opens in one read.').words, 'The history opens in one read.');
});

test('a record stands in the turn of the work its Run was at, as the work itself does', async () => {
  const says = (id: string, n: number, runId: string, toState: 'doing' | 'done') => entry(id, n, { actor: owner, runId, fromState: 'doing', toState });
  const read = async (...bundles: ReturnType<typeof bundle>[]) => {
    const history = new ProjectedHistory(), point = frame(new FakeRecords([bundle('P1'), ...bundles]));
    const page = taskHistoryWindowSchema.parse(history.read(point, 'T2'));
    const { turns } = await history.work(point, 'T2', Object.keys(page.turns ?? {}), new RunTallyCache('/none'));
    return { turns, part: Object.fromEntries(page.events.map(event => [event.id, event.turn && `${event.turn.key} ${event.turn.part}`])) };
  };
  // A Run that took in the answer to its own question reports on the answer.
  const answered = await read({ ...bundle('T2', 'P1', [
    entry('asked', 6, { kind: 'asked', actor: owner, askedTo: null, title: 'Use it?', runId: 'R1', decide: [{ decide_kind: 'accept', decide_question: 'Use it?' }] }),
    judged(entry('answer', 8, { kind: 'answered', actor: human, questionId: 'asked' }), taken('R1', 'fix')),
    entry('asked-again', 16, { kind: 'asked', actor: owner, askedTo: null, title: 'Use the revision?', runId: 'R1',
      decide: [{ decide_kind: 'accept', decide_question: 'Use the revision?' }] }),
    judged(entry('answer-again', 18, { kind: 'answered', actor: human, questionId: 'asked-again' }), taken('R1', 'adopted')),
    says('done', 20, 'R1', 'done'),
    judged(entry('approved', 22, { kind: 'review_approved', actor: human, runId: 'R1', fromState: 'waiting', toState: 'done' }), taken('start', 'adopted'))]),
  placements: [place('T2', 'owner'), place('T2', 'worker')],
  requests: [request('start', 'T2', 'owner', 1, human, 'R1'), request('w', 'T2', 'worker', 4, owner, 'R3'),
    request('more', 'T2', 'owner', 9, human, 'R2'), request('wB', 'T2', 'worker', 12, owner, 'R4'),
    request('wake', 'T2', 'owner', 19, owner, 'R5', { purpose: 'return_continuation' })],
  returns: [{ id: 'ret', requestId: null, outcome: 'answer', toTaskId: 'T2', boundaryRunId: null, causeLogId: 'answer-again',
    holdReason: null, holdProblemReason: null, createdAt: at(18), resolution: null,
    deliveries: [{ wakeRequestId: 'wake', reservedAt: at(19), receivedAt: at(19), consumedAt: at(19), releasedAt: null, releaseReason: null }] }],
  runs: [run('R1', 'T2', 'owner', 'start', 1, 21), run('R2', 'T2', 'owner', 'more', 9, 9, { state: 'joined', into: 'R1' }),
    run('R3', 'T2', 'worker', 'w', 4, 5, { caller: { run: 'R1' } }), run('R4', 'T2', 'worker', 'wB', 12, 15, { caller: { run: 'R1' } }),
    run('R5', 'T2', 'owner', 'wake', 19, 19, { state: 'joined', into: 'R1' })] });
  assert.equal(answered.part.asked, 'start result');
  // Each answer opens the turn the work it starts goes on in.
  assert.equal(answered.part.done, 'answer-again result');
  assert.deepEqual([answered.part.answer, answered.part.more, answered.part['answer-again']], ['answer ask', 'answer ask', 'answer-again ask']);
  assert.deepEqual(['start', 'answer', 'answer-again'].map(key => answered.turns[key]?.verdicts.map(({ code, at }) => [code, at])),
    [[['fix', at(8)]], [['adopted', at(18)]], [['adopted', at(22)]]]);
  assert.deepEqual(answered.turns.start!.jobs.map(job => job.id), ['w']);
  assert.deepEqual(answered.turns.answer!.jobs.map(job => job.id), ['wB']);

  const replacedQuestion = await read({ ...bundle('T2', 'P1', [
    entry('asked', 5, { kind: 'asked', actor: owner, askedTo: null, title: 'Accept?', runId: 'R1', decide: [{ decide_kind: 'accept' }] }),
    says('done', 8, 'R1', 'done'),
    judged(entry('answer', 10, { kind: 'answered', actor: human, questionId: 'asked' }), taken('R1', 'fix'))]),
    placements: [place('T2', 'owner')], requests: [request('start', 'T2', 'owner', 1, human, 'R1')],
    runs: [run('R1', 'T2', 'owner', 'start', 1, 9, { supersededBy: 'R2' })] });
  assert.equal(replacedQuestion.part.done, 'start result');
  assert.equal(replacedQuestion.turns.start!.verdicts[0]?.code, 'fix', 'a later result in the turn does not hide the answer');

  const approvedSince = await read({ ...bundle('T2', 'P1', [
    entry('asked', 5, { kind: 'asked', actor: owner, askedTo: null, title: 'Accept?', runId: 'R1', decide: [{ decide_kind: 'accept' }] }),
    says('done', 8, 'R1', 'done'),
    judged(entry('answer', 10, { kind: 'answered', actor: human, questionId: 'asked' }), taken('R1', 'fix')),
    judged(entry('approved', 12, { kind: 'review_approved', actor: human, runId: 'R1', fromState: 'waiting', toState: 'done' }), taken('start', 'adopted'))]),
    placements: [place('T2', 'owner')], requests: [request('start', 'T2', 'owner', 1, human, 'R1')], runs: [run('R1', 'T2', 'owner', 'start', 1, 9)] });
  assert.deepEqual(approvedSince.turns.start!.verdicts.map(verdict => verdict.code), ['fix', 'adopted']);

  // Woken by a return after a newer ask, a Run reports on the newer; the child's records are of the turn that sent the work.
  const woken = await read({ ...bundle('T2', 'P1', [says('first', 7, 'R1', 'done'), says('woken', 14, 'R4', 'done')]),
    placements: [place('T2', 'owner')], requests: [request('start', 'T2', 'owner', 1, human, 'R1'), request('next', 'T2', 'owner', 9, human, 'R3'),
      request('wake', 'T2', 'owner', 13, owner, 'R4', { purpose: 'return_continuation' })],
    runs: [run('R1', 'T2', 'owner', 'start', 1, 7), run('R3', 'T2', 'owner', 'next', 9, 11), run('R4', 'T2', 'owner', 'wake', 13, 15)],
    returns: [{ id: 'ret', requestId: 'c1', outcome: 'succeeded', toTaskId: 'T2', boundaryRunId: 'R5', causeLogId: null, holdReason: null, holdProblemReason: null, createdAt: at(12),
      deliveries: [{ wakeRequestId: 'wake', reservedAt: at(13), receivedAt: at(13), consumedAt: at(15), releasedAt: null, releaseReason: null }], resolution: null }] },
  { ...bundle('T3', 'T2', [entry('child', 12, { actor: { kind: 'placement', placementId: 'child' }, runId: 'R5', fromState: 'doing', toState: 'done' })]),
    placements: [place('T3', 'child')], requests: [request('c1', 'T3', 'child', 4, owner, 'R5'), request('c2', 'T3', 'child', 5, owner, 'R6')],
    runs: [run('R5', 'T3', 'child', 'c1', 4, 12, { caller: { run: 'R1' } }), run('R6', 'T3', 'child', 'c2', 12, 14, { state: 'failed', reason: 'exit', caller: { run: 'R1' } })] });
  assert.deepEqual([woken.part.child, woken.part.R6, woken.part.woken], ['start told', 'start notice', 'next result']);
  assert.deepEqual(woken.turns.start!.jobs.map(job => job.id), ['c1', 'c2']);
  assert.equal(woken.turns.start!.jobs[1]!.report?.failure?.reason, 'exit');

  // A Run still at an older ask answers that one: what was asked before that answer came joins its turn, so no row of
  // it stands after a newer turn's start; what is asked after it is a turn of its own.
  const late = await read({ ...bundle('T2', 'P1', [says('early', 3, 'R1', 'done'), says('late', 8, 'R1', 'done')]), placements: [place('T2', 'owner')],
    requests: [request('a', 'T2', 'owner', 1, human, 'R1'), request('b', 'T2', 'owner', 5, human, 'R2'), request('c', 'T2', 'owner', 12, human, 'R3')],
    runs: [run('R1', 'T2', 'owner', 'a', 1, 9), run('R2', 'T2', 'owner', 'b', 9, 11), run('R3', 'T2', 'owner', 'c', 12, 14)] });
  assert.deepEqual([late.part.late, late.part.b, late.part.c], ['a result', 'a ask', 'c ask']);

  // A correction another request joined is answered by the Run that took both in.
  const joined = await read({ ...bundle('T2', 'P1', [decision('w2', 8, 'w1', 'fix'), decision('take', 14, 'w3', 'adopted')]),
    placements: [place('T2', 'owner'), place('T2', 'other-worker'), place('T2', 'worker')],
    requests: [request('start', 'T2', 'owner', 1, human, 'R1'), request('w1', 'T2', 'worker', 4, owner, 'R2'),
      request('w2', 'T2', 'worker', 8, owner, 'R3'), request('w3', 'T2', 'worker', 9, owner, 'R4')],
    runs: [run('R1', 'T2', 'owner', 'start', 1, 30), run('R2', 'T2', 'worker', 'w1', 4, 6, { caller: { run: 'R1' } }),
      run('R3', 'T2', 'worker', 'w2', 8, 10, { caller: { run: 'R1' }, state: 'failed', reason: 'exit', supersededBy: 'R5', agent: 'claude', launch: inertFixtureLaunch('claude', { model: 'opus', effort: 'high' }) }),
      run('R4', 'T2', 'worker', 'w3', 9, 9, { state: 'joined', into: 'R3', caller: { run: 'R1' } }),
      run('R5', 'T2', 'other-worker', 'w2', 10, 12, { caller: { run: 'R1' }, agent: 'codex', launch: inertFixtureLaunch('codex', { model: 'gpt-6.2-sol', effort: 'medium' }) })] });
  assert.deepEqual(joined.turns.start!.jobs.find(job => job.id === 'w1')?.verdicts[0]?.next?.last, { end: 'adopted', at: at(14) });
  const joinedJobs = joined.turns.start!.jobs.filter(job => job.requests.some(request => ['w2', 'w3'].includes(request.id)));
  assert.deepEqual(joinedJobs.map(job => [job.requests.map(request => request.id), job.report?.run]), [[['w2', 'w3'], 'R5']]);
  assert.deepEqual(joinedJobs[0]?.verdicts.map(verdict => verdict.code), ['adopted']);
  assert.deepEqual(joinedJobs[0]?.requests.map(request => request.initialAgent), [
    { agent: 'claude', modelId: 'opus', effort: 'high' }, { agent: 'claude', modelId: 'opus', effort: 'high' },
  ]);
});

test('two questions from one Run are counted separately and name their original recipient', async () => {
  const ask = (id: string, time: number) => entry(id, time, { kind: 'asked', actor: owner,
    askedTo: 'T2', runId: 'R3', decide: [{ decide_kind: 'accept', decide_question: id }] });
  const answer = (id: string, time: number, questionId: string, code: 'fix' | 'adopted') =>
    judged(entry(id, time, { kind: 'answered', questionId, actor: { kind: 'placement', placementId: 'grandparent' } }),
      taken('R3', code), { actorTask: 'T2' });
  const target = { ...bundle('T4', 'T3', [ask('layout', 4), ask('wording', 5), report('done', 6, 'R3'),
    answer('fix', 7, 'layout', 'fix'), answer('adopt', 8, 'wording', 'adopted')]),
    placements: [place('T4', 'owner')],
    requests: [request('start', 'T4', 'owner', 1, human, 'R3')],
    runs: [run('R3', 'T4', 'owner', 'start', 1, 6)] };
  const point = frame(new FakeRecords([bundle('P1'), bundle('T2'), bundle('T3', 'T2'), target]));
  const history = new ProjectedHistory();
  assert.equal(history.read(point, 'T4').turns.start?.takenLine, 'adopted');
  const work = (await history.work(point, 'T4', ['start'], new RunTallyCache('/none'))).turns.start!;
  assert.deepEqual(work.verdicts.map(verdict => [verdict.code, verdict.question]),
    [['fix', { id: 'layout', title: 'layout', askedTo: 'T2' }], ['adopted', { id: 'wording', title: 'wording', askedTo: 'T2' }]]);
  const reader = new AnalysisTurnReader();
  const grouped = analysisTurnsListSchema.parse(await reader.read(point, { task: 'T4', by: 'decision' }, null, 'UTC', new Map(), new Map()));
  assert.deepEqual(grouped.breakdown?.rows.filter(row => row.key !== 'none').map(({ key, turns }) => [key, turns]), [['adopted', 1], ['fix', 1]]);
  const filtered = analysisTurnsListSchema.parse(await reader.read(point, { task: 'T4', reason: 'decision:shortfall' }, null, 'UTC', new Map(), new Map()));
  assert.deepEqual(filtered.rows?.[0]?.verdicts, [{ code: 'fix', cause: 'shortfall' }, { code: 'adopted', cause: null }]);
});

test('what the Coordinator passed on of your words to a child stands in the parent\'s History with those words; other requests to it do not', () => {
  const said = (message: string): TaskActor => ({ kind: 'main', provider: 'claude', conversationId: 'space', message });
  const parent = { ...bundle('T2'), dialogues: [{ taskId: 'T2', messageId: 'here', at: at(1), words: 'Hide empty results.', answer: 'I asked both.' }],
    placements: [place('T2', 'owner')], requests: [request('mine', 'T2', 'owner', 2, said('here'), null)] };
  const child = { ...bundle('T3', 'T2'), placements: [place('T3', 'child-owner')],
    requests: [request('passed', 'T3', 'child-owner', 2, said('here'), null), request('other', 'T3', 'child-owner', 3, said('elsewhere'), null)] };
  const history = new ProjectedHistory();
  // Before the words are recorded here, the child's request is the child's own; once they are, the same History shows it.
  const before = history.read(frame(new FakeRecords([bundle('P1'), { ...parent, dialogues: [] }, child])), 'T2');
  assert.equal(before.events.some(event => event.id === 'passed'), false);
  const page = history.read(frame(new FakeRecords([bundle('P1'), parent, child], pv(2))), 'T2');
  const requests = page.events.filter(event => event.kind === 'request');
  assert.deepEqual(requests.map(event => [event.taskId, event.id, event.turn?.part]).sort(), [['T2', 'mine', 'covered'], ['T3', 'passed', 'covered']]);
});

test('a project has no turns: its History is what was asked of the Tasks under it and what they said', () => {
  const page = new ProjectedHistory().read(frame(new FakeRecords([bundle('P1'), { ...bundle('T2', 'P1', [report('done', 4, 'R1')]),
    placements: [place('T2', 'owner')], requests: [request('start', 'T2', 'owner', 1, human, 'R1')], runs: [run('R1', 'T2', 'owner', 'start', 1, 5)] }])), 'P1');
  assert.deepEqual(page.events.map(event => [event.id, event.turn]), [['done', undefined], ['start', undefined]]);
  assert.deepEqual(Object.keys(page.turns ?? {}), []);
});

test('words are taken from a line however long and odd in time that grows with it', () => {
  const began = performance.now();
  requestHeading('['.repeat(200_000));
  requestHeading('[a]('.repeat(50_000));
  reportWords('[a]('.repeat(50_000));
  assert.ok(performance.now() - began < 1_000);
});

test('an answer that comes back as a return opens the turn its owner goes on in, and nobody idle has a line', async () => {
  const asks = (id: string, n: number, runId: string) => entry(id, n, { kind: 'asked', actor: owner, askedTo: null, title: id, runId, decide: [{ decide_kind: 'choose', decide_question: id }] });
  const back = (id: string, requestId: string) => ({ id, requestId, outcome: 'answer' as const, toTaskId: 'T2', boundaryRunId: null, causeLogId: null, holdReason: null, holdProblemReason: null, createdAt: at(8),
    deliveries: [{ wakeRequestId: 'wake', reservedAt: at(9), receivedAt: at(9), consumedAt: at(20), releasedAt: null, releaseReason: null }], resolution: null });
  const current = { ...bundle('T2', 'P1', [asks('first?', 6, 'R1'), entry('answer', 8, { kind: 'answered', actor: human, questionId: 'first?' }), asks('next?', 18, 'R3'),
    entry('placed', 12, { kind: 'placement_changed', actor: human, placementEffect: 'member', reason: { placed: { code: 'policy' } } })]),
  placements: [place('T2', 'owner'), place('T2', 'worker')],
  requests: [request('start', 'T2', 'owner', 1, human, 'R1'),
    request('joined', 'T2', 'owner', 3, human, 'R2', { body: '## Tarea:\n- **Revisa** los registros. Conserva los datos.' }),
    request('w1', 'T2', 'worker', 4, owner, 'R4'),
    request('wake', 'T2', 'owner', 9, owner, 'R3', { purpose: 'return_continuation' }), request('w2', 'T2', 'worker', 10, owner, 'R5')],
  runs: [run('R1', 'T2', 'owner', 'start', 1, 7), run('R2', 'T2', 'owner', 'joined', 3, 3, { state: 'joined', into: 'R1' }), run('R3', 'T2', 'owner', 'wake', 9, 20),
    run('R4', 'T2', 'worker', 'w1', 4, 12, { caller: { run: 'R1' } }), run('R5', 'T2', 'worker', 'w2', 10, 15, { caller: { run: 'R3' } })],
  returns: [back('ret', 'w1')] };
  const history = new ProjectedHistory(), point = frame(new FakeRecords([bundle('P1'), current as never]));
  const page = taskHistoryWindowSchema.parse(history.read(point, 'T2'));
  const part = Object.fromEntries(page.events.map(event => [event.id, `${event.turn!.key} ${event.turn!.part}`]));
  assert.deepEqual([part['first?'], part.answer, part['next?']], ['start result', 'answer ask', 'answer result']);
  const { turns } = await history.work(point, 'T2', ['start', 'answer'], new RunTallyCache('/none', (async () => null) as never));
  assert.deepEqual(turns.start!.jobs.filter(job => job.requests.length).map(job => job.id), ['w1']);
  assert.deepEqual(turns.answer!.jobs.filter(job => job.requests.length).map(job => job.id), ['w2']);
  assert.deepEqual(turns.answer!.working.map(span => span.from), [at(9), at(10)]);
  for (const turn of [turns.start!, turns.answer!]) assert.deepEqual(turn.seats.filter(seat => seat.role !== 'user').map(seat => [seat.role, seat.ms > 0]), [['owner', true], ['member', true]]);
  assert.deepEqual([page.turns!.start!.seats, page.turns!.answer!.seats], [2, 2]);
  assert.equal(page.events.find(event => event.id === 'joined')?.title, 'Revisa los registros. Conserva los datos.');
});

test('a reported model labels analysis without splitting a restarted owner’s History seat', async () => {
  const launch = { ...record('R1').launch, values: { model: 'opus', effort: 'high' } };
  const current = { ...bundle('T2', 'P1'),
    placements: [place('T2', 'owner'), place('T2', 'worker')],
    requests: [request('start', 'T2', 'owner', 1, human, 'R1'), request('work', 'T2', 'worker', 3, owner, 'R2'),
      request('wake', 'T2', 'owner', 6, owner, 'R3', { purpose: 'return_continuation' })],
    runs: [run('R1', 'T2', 'owner', 'start', 1, 4, { launch }),
      run('R2', 'T2', 'worker', 'work', 3, 5, { caller: { run: 'R1' } }),
      run('R3', 'T2', 'owner', 'wake', 6, 9, { launch, state: 'running', ended_at: null })],
  };
  const history = new ProjectedHistory(), cache = new RunTallyCache('/none', (async () => null) as never);
  const frameOfTurn = frame(new FakeRecords([bundle('P1'), current as never]));
  const input = { task: 'T2', turn: 'start' }, reader = new AnalysisTurnReader();
  const read = async (models: ReadonlyMap<string, string>) => analysisTurnDetailSchema.parse(
    await reader.read(frameOfTurn, input, null, 'UTC', models, new Map()));
  const [before, after, screen] = await Promise.all([read(new Map()), read(new Map([['R1', 'claude-opus-5-6']])),
    history.work(frameOfTurn, 'T2', ['start'], cache)]);
  const model = (detail: typeof before) => detail.records.flatMap(item => item.type === 'run' && item.run.id === 'R1' ? [item.run.model] : [])[0];
  // Analysis spells the launch alias out; the reported model replaces it.
  assert.equal(model(before), 'claude-opus-5-5');
  assert.equal(model(after), 'claude-opus-5-6');
  const ownerSeats = screen.turns.start!.seats.filter(seat => seat.role === 'owner');
  assert.deepEqual(ownerSeats.map(seat => seat.modelId), ['opus']);
});

async function parentHistory(...tasks: ReturnType<typeof bundle>[]) {
  const history = new ProjectedHistory(), point = frame(new FakeRecords([bundle('P1'), ...tasks]));
  const page = taskHistoryWindowSchema.parse(history.read(point, 'T2'));
  const { turns } = taskTurnsSchema.parse(await history.work(point, 'T2', Object.keys(page.turns ?? {}), new RunTallyCache('/none')));
  return { page, turns };
}

const childActor: TaskActor = { kind: 'placement', placementId: 'child' };
const parentAsks = (runs: Partial<ReturnType<typeof bundle>> = {}) => ({
  ...bundle('T2', 'P1', [report('first', 8, 'R1')]), placements: [place('T2', 'owner')],
  requests: [request('start', 'T2', 'owner', 1, human, 'R1'), request('later', 'T2', 'owner', 10, human, 'R2')],
  runs: [run('R1', 'T2', 'owner', 'start', 1, 8), run('R2', 'T2', 'owner', 'later', 10, 11)], ...runs,
});

test('a direct child’s question to the user and its unreceived answer stay in the turn that asked it', async () => {
  const child = bundle('T3', 'T2', [
    entry('question', 5, { kind: 'asked', actor: childActor, runId: 'R3', title: 'What should we ship?', askedTo: null,
      description: 'Choose the scope.', decide: [{ decide_kind: 'choose', decide_question: 'What should we ship?' }] }),
    entry('answer', 12, { kind: 'answered', actor: human, questionId: 'question' }),
  ]);
  const grandchild = bundle('T4', 'T3', [
    entry('deeper', 6, { kind: 'asked', actor: { kind: 'placement', placementId: 'deeper' }, title: 'A deeper question',
      description: 'Choose the scope.', askedTo: null, decide: [{ decide_kind: 'choose', decide_question: 'A deeper question' }] }),
    entry('deeper-answer', 13, { kind: 'answered', actor: human, questionId: 'deeper' }),
  ]);
  const { page, turns } = await parentHistory(parentAsks(), { ...child,
    placements: [place('T3', 'child')], requests: [request('child-work', 'T3', 'child', 3, owner, 'R3')],
    runs: [run('R3', 'T3', 'child', 'child-work', 3, 5, { caller: { run: 'R1' } })],
  }, grandchild);
  const question = page.events.find(event => event.id === 'question');
  const answer = page.events.find(event => event.id === 'answer');
  assert.deepEqual([question?.askedTo, question?.closure, question?.turn?.key, answer?.turn?.key, answer?.recipient],
    ['user', 'answered', 'start', 'start', null]);
  assert.ok(turns.start!.seats.some(seat => seat.role === 'child' && seat.task === 'T3'));
  assert.ok(page.events.every(event => event.taskId !== 'T4'));
});

test('a request sent as an answer carries its question even after a newer parent turn', async () => {
  const child = bundle('T3', 'T2', [
    entry('question', 5, { kind: 'asked', actor: childActor, runId: 'R3', title: 'What should we ship?', askedTo: 'T2',
      description: 'Choose the scope.', decide: [{ decide_kind: 'choose', decide_question: 'What should we ship?' }] }),
    entry('withdrawn', 11, { kind: 'question_withdrawn', actor: owner, questionId: 'question' }),
    entry('reply', 12, { kind: 'request_accepted', actor: owner, answers: 'question' }),
    entry('returned', 16, { actor: childActor, runId: 'R4', fromState: 'doing', toState: 'done' }),
  ]);
  const { page, turns } = await parentHistory(parentAsks(), { ...child,
    placements: [place('T3', 'child')], requests: [request('child-work', 'T3', 'child', 3, owner, 'R3'),
      request('reply', 'T3', 'child', 12, owner, 'R4', { answersQuestion: 'question' })],
    runs: [run('R3', 'T3', 'child', 'child-work', 3, 5, { caller: { run: 'R1' } }),
      run('R4', 'T3', 'child', 'reply', 12, 17, { caller: { run: 'R2' } })],
  });
  const reply = turns.start!.jobs.find(job => job.requests.some(request => request.id === 'reply'));
  assert.deepEqual(reply?.requests[0]?.answers, { id: 'question', title: 'What should we ship?' });
  assert.equal(reply?.report?.run, 'R4');
  assert.equal(page.events.find(event => event.id === 'returned')?.turn?.key, 'start');
  assert.ok(!turns.later!.jobs.some(job => job.requests.some(request => request.id === 'reply')));
});

test('a child’s line counts the work below it and only that work’s time within the turn', async () => {
  const launch = { ...record('R1').launch, values: { model: 'opus', effort: 'high' } };
  const child = { ...bundle('T3', 'T2'), placements: [place('T3', 'child'), place('T3', 'child-worker')],
    requests: [request('child-work', 'T3', 'child', 3, owner, 'R3'), request('worker-work', 'T3', 'child-worker', 5, childActor, 'R4')],
    runs: [run('R3', 'T3', 'child', 'child-work', 3, 6, { launch, caller: { run: 'R1' } }),
      run('R4', 'T3', 'child-worker', 'worker-work', 5, 24, { caller: { run: 'R3' } })] };
  const { turns } = await parentHistory(parentAsks(), child);
  const work = turns.start!;
  assert.equal(work.ms, 9_000, 'the worker only extends the time to the next turn');
  assert.deepEqual(work.seats.filter(seat => seat.role === 'child').map(({ task, modelId, effort, ms }) => [task, modelId, effort, ms]),
    [['T3', null, null, 8_000]]);
  assert.ok(!work.jobs.some(job => job.runs.includes('R4')));
});

const coordinator: TaskActor = { kind: 'main', provider: 'claude', conversationId: '00000000-0000-4000-8000-000000000000' };
const placementChange = (id: string, n: number, placementId: string) =>
  entry(id, n, { kind: 'responsible_changed', actor: owner, placementId, placementRevision: 1,
    placementEffect: 'responsible', reason: { placed: { code: 'policy' } } });

test('stops and execution interruptions retain their recorded endings without being counted as failed results', async () => {
  const outcomes: [Partial<RunRecord>, TaskActor | null, unknown][] = [
    [{ state: 'cancelled', reason: 'stopped' }, owner, { kind: 'stopped', by: 'self', started: true, replaced: true }],
    [{ state: 'cancelled', reason: 'stopped', started_at: null }, human, { kind: 'stopped', by: 'user', started: false, replaced: false }],
    [{ state: 'cancelled', reason: 'stopped' }, coordinator, { kind: 'stopped', by: 'coordinator', started: true, replaced: false }],
    [{ state: 'cancelled', reason: 'stopped' }, childActor, { kind: 'stopped', by: 'child', started: true, replaced: false }],
    [{ state: 'cancelled', reason: 'stopped' }, null, { kind: 'stopped', by: null, started: true, replaced: false }],
    [{ state: 'cancelled', reason: 'scope_invalidated' }, null, { kind: 'cancelled' }],
    [{ state: 'failed', reason: 'timeout' }, null, { kind: 'timeout' }],
    [{ state: 'failed', reason: 'launch', availability: { cause: 'agent_unavailable' } }, null, { kind: 'launch' }],
    [{ state: 'needs_review', reason: 'conversation_busy' }, null, { kind: 'needs_review', reason: 'conversation_busy' }],
    [{ state: 'needs_review', reason: 'manager_lost' }, null, { kind: 'needs_review', reason: 'manager_lost' }],
    [{ state: 'queued', started_at: null, ended_at: null, pids: { manager: null, agent: null } }, null, { kind: 'unconfirmed' }],
    [{ state: 'failed', reason: 'exit', availability: { cause: 'weekly_limit' } }, null, { kind: 'limit', cause: 'weekly_limit' }],
    [{ state: 'failed', reason: 'exit', availability: { cause: 'usage_limit' } }, null, { kind: 'limit', cause: 'usage_limit' }],
    [{ state: 'failed', reason: 'output', availability: { cause: 'model_capacity' } }, null, { kind: 'unavailable', cause: 'model_capacity' }],
    [{ state: 'failed', reason: 'exit', availability: { cause: 'signed_out', signIn: 'agy login' } }, null,
      { kind: 'unavailable', cause: 'signed_out', signIn: 'agy login' }],
    [{ state: 'failed', reason: 'exit' }, null, null],
  ];
  for (const [runFields, actor, expected] of outcomes) {
    const replaced = actor === owner;
    const logs = [placementChange('assigned', 2, 'child'),
      ...(actor ? [entry('stop', 6, { kind: 'run_stop_requested', actor, runIds: ['R3'] })] : []),
      ...(replaced ? [placementChange('replacement', 8, 'replacement')] : [])];
    const child = { ...bundle('T3', 'T2', logs),
      ...(runFields.state === 'queued' && { inputs: { uncertain: new Map([['child', new Set(['R3'] as const)]]), closed: new Set<never>() } }),
      placements: [place('T3', 'child', replaced ? at(7) : null), ...(replaced ? [place('T3', 'replacement')] : [])],
      requests: [request('child-work', 'T3', 'child', 3, owner, 'R3')],
      runs: [run('R3', 'T3', 'child', 'child-work', 3, 7, { caller: { run: 'R1' }, ...runFields })] };
    const { turns } = await parentHistory(parentAsks(), child);
    const job = turns.start!.jobs.find(job => job.requests[0]?.id === 'child-work');
    assert.ok(job);
    assert.deepEqual(job.ending?.outcome ?? null, expected);
    assert.equal(job.report?.failure?.reason ?? null, expected === null ? 'exit' : null);
  }
});

test('an initial placement gives its reason and a replacement appears even under ordinary policy', async () => {
  const assigned = { ...placementChange('assigned', 2, 'child'), reason: { placed: { code: 'exception' as const, note: 'Try the fallback' } } };
  const child = { ...bundle('T3', 'T2', [assigned, placementChange('replacement', 6, 'replacement')]),
    placements: [place('T3', 'child', at(6)), place('T3', 'replacement')] };
  const { turns } = await parentHistory(parentAsks(), child);
  assert.deepEqual(turns.start!.notes.filter(note => note.kind === 'placed').map(note => [note.id, note.code]), [['assigned', 'exception']]);
  assert.deepEqual(turns.start!.notes.filter(note => note.kind === 'responsible').map(note => [note.action, note.placement]),
    [['replaced', 'replacement']]);
});

test('a Task stop or handover identifies who stopped the work from the open Task', async () => {
  const parentActor: TaskActor = { kind: 'placement', placementId: 'parent' };
  const member: TaskActor = { kind: 'placement', placementId: 'worker' };
  const upstream = { ...bundle('T1'), placements: [place('T1', 'parent')] };
  const home = parentAsks({ task: bundle('T2', 'T1', [report('first', 8, 'R1')]).task,
    placements: [place('T2', 'owner'), place('T2', 'worker')] });
  const interrupted = run('R3', 'T3', 'child', 'child-work', 3, 7, { state: 'cancelled', reason: 'stopped', caller: { run: 'R1' } });
  for (const [log, by, replaced] of [
    [entry('task-stop', 6, { kind: 'linked', toState: 'stopped', causeAt: at(5), actor: parentActor }), 'parent', false],
    [entry('task-stop', 6, { toState: 'stopped', actor: member }), 'member', false],
    [entry('task-stop', 6, { toState: 'stopped', actor: { kind: 'automation', automationId: 'A1', revision: 1, runNumber: 1 } }), 'automation', false],
    [{ ...placementChange('handover', 8, 'replacement'), actor: parentActor }, 'parent', true],
  ] as const) {
    const child = { ...bundle('T3', 'T2', [placementChange('assigned', 2, 'child'), log]),
      placements: [place('T3', 'child', replaced ? at(8) : null), ...(replaced ? [place('T3', 'replacement')] : [])],
      runs: [interrupted], requests: [request('child-work', 'T3', 'child', 3, owner, 'R3')] };
    const { turns } = await parentHistory(upstream, home, child);
    assert.deepEqual(turns.start!.jobs.find(job => job.id === 'child-work')?.ending?.outcome,
      { kind: 'stopped', by, started: true, replaced });
  }
});

test('child reports preserve their delivery time independently of a subsequent execution failure', async () => {
  const child = { ...bundle('T3', 'T2', [
    entry('reported', 5, { actor: childActor, runId: 'R3', fromState: 'doing', toState: 'done' }),
  ]), placements: [place('T3', 'child')],
  requests: [request('child-work', 'T3', 'child', 3, owner, 'R3'), request('follow-up', 'T3', 'child', 7, owner, 'R4')],
  runs: [run('R3', 'T3', 'child', 'child-work', 3, 6, { state: 'failed', reason: 'exit', caller: { run: 'R1' } }),
    run('R4', 'T3', 'child', 'follow-up', 7, 9, { state: 'failed', reason: 'exit', caller: { run: 'R1' } })] };
  const { turns } = await parentHistory(parentAsks(), child);
  assert.deepEqual(turns.start!.jobs.map(job => [job.report?.receivedAt, job.report?.at, job.report?.failure?.reason]),
    [[at(5), at(6), 'exit'], [undefined, at(9), 'exit']]);
});

test('an active continuation with no words keeps its working line without an empty job', async () => {
  const child = { ...bundle('T3', 'T2'), placements: [place('T3', 'child')],
    requests: [request('child-work', 'T3', 'child', 3, owner, 'R3'),
      request('wake', 'T3', 'child', 6, childActor, 'R4', { purpose: 'return_continuation' })],
    runs: [run('R3', 'T3', 'child', 'child-work', 3, 5, { caller: { run: 'R1' } }),
      run('R4', 'T3', 'child', 'wake', 6, 9, { state: 'running', ended_at: null, resumes: 'R3', caller: { run: 'R3' } })] };
  const { turns } = await parentHistory(parentAsks(), child);
  assert.ok(turns.start!.working.some(span => span.from === at(6)));
  assert.ok(!turns.start!.jobs.some(job => job.runs.includes('R4')));
});

test('a continuation that only compacted its conversation is a job said at its Run’s start', async () => {
  const child = { ...bundle('T3', 'T2'), placements: [place('T3', 'child')],
    requests: [request('child-work', 'T3', 'child', 3, owner, 'R3'),
      request('wake', 'T3', 'child', 6, childActor, 'R4', { purpose: 'return_continuation' })],
    runs: [run('R3', 'T3', 'child', 'child-work', 3, 5, { caller: { run: 'R1' } }),
      run('R4', 'T3', 'child', 'wake', 6, 9, { resumes: 'R3', caller: { run: 'R3' },
        compactions: [{ at: at(7), beforeTokens: 1000, afterTokens: 500, windowTokens: null }] })] };
  const { turns } = await parentHistory(parentAsks(), child);
  const job = turns.start!.jobs.find(job => job.runs.includes('R4'));
  // The rows and the flow place it by this time: it has no request, report or ending to say when it was.
  assert.deepEqual([job?.at, job?.requests.length, job?.report, job?.ending, job?.conversation.length], [at(6), 0, null, null, 1]);
});

test('an answer taken in by the owner still running, a request nobody ran yet and why an agent was chosen keep their places', async () => {
  const asks = (id: string, n: number, runId: string) => entry(id, n, { kind: 'asked', actor: owner, askedTo: null, title: id, runId, decide: [{ decide_kind: 'choose', decide_question: id }] });
  const current = { ...bundle('T2', 'P1', [asks('first?', 6, 'R1'), entry('answer', 8, { kind: 'answered', actor: human, questionId: 'first?' }), report('done', 20, 'R1')]),
    placements: [place('T2', 'owner'), { ...place('T2', 'worker1'), profileKey: 'claude' }, { ...place('T2', 'worker2'), profileKey: 'codex' }],
    requests: [request('start', 'T2', 'owner', 1, human, 'R1', { reason: { placed: { code: 'exception', note: 'limited' } } }), request('wake', 'T2', 'owner', 9, owner, 'R2', { purpose: 'return_continuation' }),
      request('w1', 'T2', 'worker1', 12, owner, 'R3'), request('w2', 'T2', 'worker2', 14, owner, null)],
    runs: [run('R1', 'T2', 'owner', 'start', 1, 21), run('R2', 'T2', 'owner', 'wake', 9, 9, { state: 'joined', into: 'R1', caller: { run: 'R1' } }),
      run('R3', 'T2', 'worker1', 'w1', 12, 15, { agent: 'claude', caller: { run: 'R1' } })] };
  const history = new ProjectedHistory(), point = frame(new FakeRecords([bundle('P1'), current as never]));
  const page = taskHistoryWindowSchema.parse(history.read(point, 'T2'));
  const { turns } = await history.work(point, 'T2', ['start', 'answer'], new RunTallyCache('/none', (async () => null) as never));
  assert.deepEqual(page.events.filter(event => ['first?', 'done', 'w1'].includes(event.id)).map(event => `${event.id} ${event.turn!.key}`).sort(), ['done answer', 'first? start', 'w1 answer']);
  assert.deepEqual(turns.start!.notes.map(note => note.kind === 'placed' && note.note), ['limited']);
  assert.deepEqual(page.turns!.start!.reasons, ['placed:exception']);
  assert.deepEqual(turns.answer!.seats.filter(seat => seat.role === 'member').map(seat => seat.agent), ['claude', 'codex']);
});

test('work a child went on with after an answer is asked by whoever sent the request, and its line runs while its Runs do', async () => {
  // The parent asks; the child asks back and goes on once answered; the parent's next request joins the Run still going.
  const parent = { ...bundle('T1', 'P1'), placements: [place('T1', 'owner')], requests: [request('start', 'T1', 'owner', 1, human, 'R1')],
    runs: [run('R1', 'T1', 'owner', 'start', 1, 30)] };
  const child = { ...bundle('T2', 'T1', [entry('asked', 5, { kind: 'asked', actor: { kind: 'placement', placementId: 'child' }, askedTo: 'T1', title: 'Which?', runId: 'R2',
    decide: [{ decide_kind: 'choose', decide_question: 'Which?' }] }), entry('done', 19, { actor: { kind: 'placement', placementId: 'child' }, runId: 'R3', fromState: 'doing', toState: 'done' })]),
  placements: [place('T2', 'child')],
  requests: [request('ask', 'T2', 'child', 2, owner, 'R2'), request('wake', 'T2', 'child', 7, { kind: 'placement', placementId: 'child' }, 'R3', { purpose: 'return_continuation' }),
    request('more', 'T2', 'child', 9, owner, 'R4')],
  runs: [run('R2', 'T2', 'child', 'ask', 2, 5, { caller: { run: 'R1' } }), run('R3', 'T2', 'child', 'wake', 7, 20, { caller: { run: 'R2' }, resumes: 'R2' }),
    run('R4', 'T2', 'child', 'more', 9, 9, { caller: { run: 'R1' }, state: 'joined', into: 'R3', started_at: null })] };
  const history = new ProjectedHistory(), point = frame(new FakeRecords([bundle('P1'), parent as never, child as never]));
  const keys = [...new Set(history.read(point, 'T1').events.map(event => event.turn!.key))];
  const { turns } = await history.work(point, 'T1', keys, new RunTallyCache('/none', (async () => null) as never));
  const work = Object.values(turns as Record<string, TurnWork>).find(each => each.jobs.some(job => job.requests.some(request => request.id === 'more')))!;
  const seatOf = (key: string | null) => work.seats.find(seat => seat.key === key);
  const more = work.jobs.find(job => job.requests.some(request => request.id === 'more'))!;
  // Asked by the parent's owner, not by the child's own earlier Run, so its report goes back to the parent.
  assert.deepEqual([seatOf(more.asker)?.role, seatOf(more.asker)?.task], ['owner', 'T1']);
  assert.equal(more.report?.at, at(19));
  assert.equal(more.requests[0]?.askerRun, 'R1');
  // The child's line is drawn for each of its Runs, from when each started.
  assert.deepEqual(work.working.filter(span => seatOf(span.seat)?.task === 'T2').map(span => [span.from, span.to, span.request]),
    [[at(2), at(5), 'ask'], [at(7), at(20), 'more']]);
});

test('an answer names the choices it was read as naming when it came, by their names as asked', () => {
  const at = '2026-12-02T03:00:00.000Z', actor: TaskActor = { kind: 'placement', placementId: 'p1' };
  const asked = { id: 'q1', kind: 'asked', at, title: 'May I ask the user?', description: null, actor, fromState: null, toState: null, askedTo: 'T1',
    decide: [{ decide_question: 'Ask', decide_choices: [{ decide_choice: '問う この案のまま', decide_choice_recommended: 'clear' }, { decide_choice: '直す 先に' }] },
      { decide_question: 'Name', decide_choices: [{ decide_choice: 'Atlas' }] }] } as TaskLog;
  const answer = (items: NonNullable<TaskLog['answerParts']>['items']) => ({ id: 'a1', kind: 'answered', at, title: null, description: null, actor, fromState: null, toState: null,
    questionId: 'q1', answerParts: { source: 'relay', words: true, items } }) as TaskLog;
  // A choice not the recommended one, and a choice where nothing was recommended.
  assert.deepEqual(answerPicks(answer([{ n: 1, kind: 'choice', choice: 2, recommended: false, words: true }, { n: 2, kind: 'choice', choice: 1, recommended: false, words: false }]), asked),
    [{ n: 1, choice: '直す 先に', recommended: false }, { n: 2, choice: 'Atlas', recommended: null }]);
  // Words it was not read as naming a choice name none.
  assert.equal(answerPicks(answer([{ n: 1, kind: 'unmatched', words: true }]), asked), undefined);
});

test('analysis links a child return to the original words and accounts for shared and unlinked launches once', async () => {
  const screenActor = { kind: 'main', provider: 'codex', conversationId: 'screen', message: 'screen-words' } as const;
  const measured = (n: number) => ({ includesEarlier: false, conversation: null, run: { input: n, output: 0, cacheRead: 0, cacheWrite: 0 } });
  const used = (n: number, task: string, req: string, from: number, to: number, extra: Partial<RunRecord> = {}) =>
    run('R' + n, task, 'owner', req, from, to, { usage: measured(n), ...extra });
  const delivery = (id: string, wakeRequestId: string, fields: { requestId?: string; causeLogId?: string }) => ({
    id, requestId: fields.requestId ?? null, outcome: fields.causeLogId ? 'answer' as const : 'succeeded' as const, toTaskId: 'T2',
    boundaryRunId: fields.requestId ? 'R3' as const : null, causeLogId: fields.causeLogId ?? null,
    holdReason: null, holdProblemReason: null, createdAt: at(14),
    deliveries: [{ wakeRequestId, reservedAt: at(15), receivedAt: at(16), consumedAt: at(21), releasedAt: null, releaseReason: null }],
    resolution: null,
  });
  const widget = { ...bundle('T2', 'P1', [report('reply-to-screen', 19, 'R6'), report('reply-to-answer', 24, 'R8'),
    entry('answer', 20, { kind: 'answered', questionId: 'question', actor: human }),
    judged(entry('approved-shared', 21, { kind: 'review_approved', runId: 'R4', actor: human }),
      taken('new-words', 'adopted'), { origin: 'review', subjectRun: 'R4' })]),
    dialogues: [{ taskId: 'T2', messageId: 'screen-words', at: at(1), words: 'Do the original work.', answer: null }],
    answerTexts: { answer: 'Use the first option.' },
    requests: [request('start', 'T2', 'owner', 2, screenActor, 'R1'),
      request('new-words', 'T2', 'owner', 7, human, 'R4'),
      request('joined-words', 'T2', 'owner', 8, human, 'R5'),
      request('shared-member', 'T2', 'worker', 11, owner, 'R9'),
      request('wake', 'T2', 'owner', 15, owner, 'R6', { purpose: 'return_continuation' }),
      request('lost', 'T2', 'owner', 17, owner, 'R7'),
      request('wake-answer', 'T2', 'owner', 21, owner, 'R8', { purpose: 'return_continuation' })],
    runs: [used(1, 'T2', 'start', 2, 6), used(4, 'T2', 'new-words', 7, 13),
      used(5, 'T2', 'joined-words', 8, 10, { state: 'joined', into: 'R4' }),
      used(6, 'T2', 'wake', 16, 20, { caller: { run: 'R4' } }),
      used(7, 'T2', 'lost', 17, 18), used(8, 'T2', 'wake-answer', 21, 25, { caller: { run: 'R6' } }),
      used(9, 'T2', 'shared-member', 11, 13, { role: 'worker', placementId: 'worker', caller: { run: 'R4' } })],
    returns: [delivery('child-return', 'wake', { requestId: 'child' }), delivery('answer-return', 'wake-answer', { causeLogId: 'answer' })] };
  const child = { ...bundle('T3', 'T2', [report('child-result', 13, 'R3')]),
    requests: [request('child', 'T3', 'owner', 4, owner, 'R3')],
    runs: [used(2, 'T3', 'child', 4, 7, { state: 'failed', supersededBy: 'R3', caller: { run: 'R1' } }),
      used(3, 'T3', 'child', 8, 14, { caller: { run: 'R1' } })] };
  const other = { ...bundle('T4', 'P2'), dialogues: [{ taskId: 'T4', messageId: 'screen-words', at: at(1),
    words: 'Do the original work.', answer: null }] };
  class SharedMessageRecords extends FakeRecords {
    messageTasks(id?: string) { return id === 'screen-words' ? ['T2', 'T4'] : []; }
    screenMessage(id: string) { return id === 'screen-words' ? { at: at(1), text: 'Do the original work.' } : undefined; }
  }
  const point = frame(new SharedMessageRecords([bundle('P1'), bundle('P2', 'P1'), widget, child, other]));
  const reader = new AnalysisTurnReader();
  const read = (input: Parameters<typeof reader.read>[1]) => reader.read(point, input, null, 'UTC', new Map(), new Map());
  const list = analysisTurnsListSchema.parse(await read({ period: 'all' }));
  assert.deepEqual(list.rows?.map(row => [row.turn, row.tokens, row.resultAt]), [
    ['answer', 8, at(24)], ['joined-words', null, null], ['new-words', null, null], ['screen-words', 12, at(19)],
  ]);
  assert.deepEqual([list.counts.usage, list.counts.merged, list.counts.unknown]
    .map(usage => [usage?.launches, usage?.tokens?.input]), [[5, 20], [2, 13], [1, 7]]);
  const filtered = async (input: Parameters<typeof read>[0]) => analysisTurnsListSchema.parse(await read({ period: 'all', ...input })).counts;
  const byTaken = await filtered({ decision: 'fix' });
  assert.deepEqual([byTaken.turns, byTaken.merged, byTaken.unknown], [0, null, null]);
  assert.equal(list.counts.taken.unknown, 2);
  assert.equal(list.counts.taken.adopted, 0);
  const byRoleKey = await filtered({ by: 'role', key: 'member' });
  assert.deepEqual(await filtered({ role: 'member' }), byRoleKey);
  assert.deepEqual([byRoleKey.turns, byRoleKey.merged?.launches, byRoleKey.unknown?.launches], [0, 1, 0]);
  const detail = async (turn: string) => analysisTurnDetailSchema.parse(await read({ turn }));
  const screen = await detail('screen-words');
  assert.equal(screen.text, 'Do the original work.');
  const own = analysisTurnDetailSchema.parse(await reader.read(point, { turn: 'screen-words' }, 'P1', 'UTC', new Map(), new Map()));
  assert.equal(own.text, null);
  assert.ok(own.records.every(item => item.type !== 'request' || item.request.task !== 'T4'));
  const ownList = analysisTurnsListSchema.parse(await reader.read(point, { period: 'all' }, 'P1', 'UTC', new Map(), new Map()));
  assert.equal(ownList.rows?.find(row => row.turn === 'screen-words')?.words, '');
  assert.deepEqual(screen.records.flatMap(item => item.type === 'run' ? [[item.run.id, item.run.link, item.run.returns]] : []),
    [['R1', 'request', []], ['R2', 'caller', []], ['R3', 'caller', []], ['R6', 'return', ['child-return']]]);
  for (const turn of ['new-words', 'joined-words']) {
    const runs = (await detail(turn)).records.flatMap(item => item.type === 'run' ? [item.run] : []);
    assert.deepEqual(runs.map(run => [run.id, run.attribution]), [['R4', 'merged'], ['R9', 'merged']]);
  }
});

test('a checklist relates requests by their receiving run and answers by their question, even when other work coincides', async t => {
  const root = mkdtempSync(join(tmpdir(), 'checklist-context-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const task = bundle('T2', 'P1', [
    entry('question', 4, { kind: 'asked', actor: owner, runId: 'R2', askedTo: null,
      decide: [{ decide_kind: 'choose', decide_question: 'Which layout?' }] }),
    entry('original-answer', 5, { kind: 'answered', questionId: 'question' }),
  ]);
  const current = { ...task, placements: [place('T2', 'worker'), place('T2', 'owner')],
    answerTexts: { 'original-answer': 'Keep the heading.' },
    checklist: [{ kind: 'added' as const, seq: 1, item: 1, at: at(1), run: 'R2', because: null,
      detail: { text: 'Layout', pass: 'Readable', how: 'review' as const, path: null, source: { kind: 'none' as const } } }],
    requests: [request('first', 'T2', 'worker', 1, human, 'R2'),
      request('joined', 'T2', 'worker', 5, owner, 'R3', { answersQuestion: 'question' }),
      request('unrelated', 'T2', 'owner', 5, human, 'R4')],
    runs: [run('R1', 'T2', 'owner', 'initial', 0, 6), run('R2', 'T2', 'worker', 'first', 1, 6),
      run('R3', 'T2', 'worker', 'joined', 5, 5, { caller: { run: 'R1' }, state: 'joined', into: 'R2' }),
      run('R4', 'T2', 'owner', 'unrelated', 5, 6)] };
  const result = await checklistTimeline(frame(new FakeRecords([bundle('P1'), current])), 'T2', 'C1', root, new ProjectedHistory());
  assert.deepEqual(result.entries.filter(event => event.kind === 'instruction')
    .map(event => [event.id, event.sourceId, event.from.role, event.run]), [
    ['req:first', 'first', 'user', 'R2'], ['req:joined', 'joined', 'owner', 'R2'], ['ans:original-answer', 'original-answer', 'user', 'R2'],
  ]);
  assert.deepEqual(Object.keys(result.runs), ['R2']);
});

test('a checklist result shares its Run’s token counts and conversation events with its timeline', async t => {
  const root = mkdtempSync(join(tmpdir(), 'checklist-tokens-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const counters = (input: number, cacheRead: number, cacheWrite: number, output: number) => ({ input, cacheRead, cacheWrite, output });
  const pin = { version: 1, generation: 1 };
  const verdict = (seq: number, runId: string, kind: 'ok' | 'ng') => ({ kind, seq, item: 1, at: at(seq), run: runId, because: null,
    detail: { ...pin, receivedVersion: 1, receivedGeneration: 1, how: 'self' as const, via: 'result' as const } });
  const current = { ...bundle('T2', 'P1'),
    checklist: [
      { kind: 'added' as const, seq: 1, item: 1, at: at(0), run: null, because: null,
        detail: { text: 'Tokens', pass: 'Counted', how: 'self' as const, path: null, source: { kind: 'none' as const } } },
      verdict(2, 'R1', 'ng'), verdict(3, 'R2', 'ok'), verdict(4, 'R3', 'ng'), verdict(5, 'R4', 'ok'), verdict(6, 'R5', 'ok'),
    ],
    runs: [
      run('R1', 'T2', 'owner', 'first', 1, 5, { usage: { conversation: null, run: counters(100, 200, 300, 400), includesEarlier: false },
        compactions: [{ at: at(2), beforeTokens: 800, afterTokens: 200, windowTokens: null }] }),
      run('R2', 'T2', 'owner', 'second', 2, 6, { state: 'running', ended_at: null,
        usage: { conversation: null, run: counters(50, 50, 0, 50), includesEarlier: false } }),
      run('R3', 'T2', 'owner', 'third', 3, 7, { resumes: 'R1' }),
      run('R4', 'T2', 'owner', 'fourth', 4, 8, { usage: { conversation: null, run: counters(10, 20, 30, 40), includesEarlier: true } }),
      run('R5', 'T2', 'owner', 'fifth', 5, 9, { pids: { manager: 100, agent: null },
        usage: { conversation: null, run: counters(10, 20, 30, 40), includesEarlier: false } }),
    ] };
  const result = await checklistTimeline(frame(new FakeRecords([bundle('P1'), current])), 'T2', 'C1', root, new ProjectedHistory());
  const contexts = Object.entries<ChecklistRunContext>(result.runs);
  assert.deepEqual(Object.fromEntries(contexts.map(([id, context]) => [id, context.tokens])),
    { R1: 1000, R2: null, R3: null, R4: null, R5: null });
  assert.deepEqual(result.runs.R1?.conversation, { startedNew: false, compactions: 1 });
  assert.deepEqual(result.runs.R2?.conversation, { startedNew: true, compactions: 0 });
  assert.deepEqual(result.runs.R3?.conversation, { startedNew: false, compactions: 0 });
  for (const [id, context] of contexts) {
    const events = result.entries.filter(event => event.kind === 'conversation' && event.run === id)
      .map(event => event.kind === 'conversation' ? event.change : null);
    assert.equal(context.conversation?.startedNew, events.includes('new'));
    assert.equal(context.conversation?.compactions, events.filter(change => change === 'compacted').length);
  }
});

test('deliverable versions follow report boundaries even when the next turn has no other version', async () => {
  const current = { ...bundle('T2', 'P1', [report('first', 4, 'R1'), report('second', 8, 'R2'), report('third', 14, 'R3')]),
    placements: [place('T2', 'owner')],
    requests: [request('start', 'T2', 'owner', 1, human, 'R1'), request('later', 'T2', 'owner', 6, human, 'R2'),
      request('third-ask', 'T2', 'owner', 10, human, 'R3'), request('pending', 'T2', 'owner', 16, human, 'R4')],
    runs: [run('R1', 'T2', 'owner', 'start', 1, 5), run('R2', 'T2', 'owner', 'later', 6, 9),
      run('R3', 'T2', 'owner', 'third-ask', 10, 15),
      run('R4', 'T2', 'owner', 'pending', 16, 19, { state: 'running', ended_at: null })] };
  const point = frame(new FakeRecords([bundle('P1'), current]));
  const history = new ProjectedHistory();
  const version = (time: number, run_id: number) => ({ key: time, created_at: at(time), run_id });
  const versions = await history.versionTurns(point, 'T2',
    [version(2, 1), version(4, 1), version(5, 1), version(8, 2), version(9, 2),
      version(13, 3), version(15, 3), version(17, 4), version(18, 1)]);
  assert.deepEqual([...versions].map(([key, turn]) => [key, turn.number]),
    [[2, 1], [4, 1], [5, 2], [8, 2], [9, 3], [13, 3], [15, 4], [17, 4], [18, 2]]);
  // The later version at 13 must not pull 5 out of turn 2. A deliverable whose latest version is
  // at 9 still belongs to turn 3, even though several turns have passed and it has no later anchor.
  assert.equal((await history.versionTurns(point, 'T2', [version(9, 2)])).get(9)?.number, 3);
  const live = versions.get(17);
  assert.ok(live && live.number !== null && live.live);

  const reported = { ...current, requests: current.requests.slice(0, 3), runs: current.runs.slice(0, 3) };
  const after = await new ProjectedHistory().versionTurns(frame(new FakeRecords([bundle('P1'), reported])), 'T2', [version(15, 3)]);
  assert.deepEqual(after.get(15), { number: null });
});

test('a version with no writer Run stays outside the turns even between a report and the next request', async () => {
  const current = { ...bundle('T2', 'P1', [report('first', 4, 'R1')]),
    placements: [place('T2', 'owner')],
    requests: [request('first-ask', 'T2', 'owner', 1, human, 'R1'), request('next-ask', 'T2', 'owner', 6, human, 'R2')],
    runs: [run('R1', 'T2', 'owner', 'first-ask', 1, 5), run('R2', 'T2', 'owner', 'next-ask', 6, 9)] };
  const point = frame(new FakeRecords([bundle('P1'), current]));
  const turns = await new ProjectedHistory().versionTurns(point, 'T2', [
    { key: 1, created_at: at(5), run_id: null },
    { key: 2, created_at: at(5), run_id: 1 },
  ]);
  assert.deepEqual([...turns].map(([key, turn]) => [key, turn.number]), [[2, 2]]);
});

test('TurnHead.number keeps the canonical 1-based turn index across paged History reads and live turns', () => {
  const count = 45; // 45 turns × 2 events (request + report) > HISTORY_WINDOW_SIZE (80) so page 1 omits older turns.
  const logs = [];
  const requests = [];
  const runs = [];
  for (let i = 1; i <= count; i++) {
    const base = i * 4;
    const live = i === count;
    requests.push(request(`t${i}`, 'T2', 'owner', base, human, `R${i}`));
    runs.push(run(`R${i}`, 'T2', 'owner', `t${i}`, base, live ? base + 1 : base + 3, live ? { state: 'running', ended_at: null } : {}));
    if (!live) logs.push(report(`r${i}`, base + 2, `R${i}`));
  }
  const current = {
    ...bundle('T2', 'P1', logs),
    placements: [place('T2', 'owner')],
    requests,
    runs,
  };
  const point = frame(new FakeRecords([bundle('P1'), current]));
  const history = new ProjectedHistory();
  // Page 1 (latest) stops before the oldest turns, yet assigns canonical 1-based numbers.
  const newest = taskHistoryWindowSchema.parse(history.read(point, 'T2', { mode: 'latest' }));
  assert.equal(newest.hasOlder, true, 'page 1 stops before the oldest turns');
  assert.ok(newest.oldestKey);
  assert.equal(newest.turns[`t${count}`]?.number, count);
  assert.equal(newest.turns[`t${count - 1}`]?.number, count - 1);
  assert.equal(newest.turns.t1, undefined, 'oldest turn is not in page 1');
  assert.equal(newest.live?.key, `t${count}`);
  assert.equal(newest.live?.head.number, count);
  // Page 2 (older) preserves canonical numbering all the way back to Turn 1.
  const older = taskHistoryWindowSchema.parse(history.read(point, 'T2', { mode: 'older', before: newest.oldestKey!, limit: 40 }));
  assert.equal(older.turns.t1?.number, 1);
  assert.equal(older.turns.t2?.number, 2);
  assert.equal(older.live?.head.number, count);
});

test('historyRunStats matches canonical sumUsage across live, needs_review, unknown-token and subtree Runs', async t => {
  const root = mkdtempSync(join(tmpdir(), 'history-run-stats-parity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tokensA = { input: 100, output: 40, cacheRead: 200, cacheWrite: 60 };
  const tokensB = { input: 50, output: 10, cacheRead: 0, cacheWrite: 25 };
  const r1 = { ...run('R1', 'T2', 'owner', 'q1', 1, 6, { usage: { conversation: null, run: tokensA, includesEarlier: false } }), resultHead: 'Done with owner work.' };
  const r2 = { ...run('R2', 'T2', 'worker', 'q2', 7, 10, { state: 'needs_review', ended_at: null }), resultHead: 'Worker review result.' };
  const r3 = run('R3', 'T2', 'owner', 'q3', 11, 12, { state: 'running', ended_at: null });
  const r4 = run('R4', 'T2', 'owner', 'q4', 12, 13, { state: 'queued', started_at: null, ended_at: null, pids: { manager: null, agent: null } });
  const r5 = { ...run('R5', 'T3', 'child', 'q5', 2, 5, { usage: { conversation: null, run: tokensB, includesEarlier: false } }), resultHead: 'Child finished.' };
  const r6 = run('R6', 'T3', 'child-worker', 'q6', 6, 9, { state: 'running', ended_at: null });
  const task = {
    ...bundle('T2', 'P1'),
    placements: [place('T2', 'owner'), place('T2', 'worker')],
    requests: [
      request('q1', 'T2', 'owner', 1, human, 'R1'),
      request('q2', 'T2', 'worker', 7, owner, 'R2'),
      request('q3', 'T2', 'owner', 11, human, 'R3'),
      request('q4', 'T2', 'owner', 12, human, 'R4'),
    ],
    runs: [r1, r2, r3, r4],
  };
  const child = {
    ...bundle('T3', 'T2'),
    placements: [place('T3', 'child'), place('T3', 'child-worker')],
    requests: [
      request('q5', 'T3', 'child', 2, owner, 'R5'),
      request('q6', 'T3', 'child-worker', 6, { kind: 'placement', placementId: 'child' }, 'R6'),
    ],
    runs: [r5, r6],
  };
  const bodyReads: string[][] = [];
  class SpyRecords extends FakeRecords {
    override requestBodies(ids: readonly string[]) {
      bodyReads.push([...ids].sort());
      return super.requestBodies(ids);
    }
  }
  const records = new SpyRecords([bundle('P1'), task, child]);
  const cache = new RunTallyCache(root);

  const selfStats = taskRunStatsSchema.parse(await historyRunStats(records, 'T2', 'self', cache));
  assert.deepEqual(bodyReads.at(-1), ['q2', 'q3'], 'skips owner runs with resultHead (q1) and non-contributing queued runs (q4)');
  const selfCanonical = sumUsage([r1, r2, r3, r4].map(runUsageSource), null);
  const selfStarts = runningSinceOf([r1, r2, r3, r4].map(r => runUsage(runUsageSource(r))));
  assert.equal(selfStats.runs, selfCanonical.runs);
  assert.equal(selfStats.ms, selfCanonical.runMs);
  assert.deepEqual(selfStats.tokens, selfCanonical.tokens);
  assert.equal(selfStats.tokensUnknown, selfCanonical.tokensUnknown);
  assert.deepEqual(selfStats.runningSince, selfStarts);
  assert.equal(selfStats.usesUnknown, 2, 'only non-live witnessed runs (R1, R2) count toward usesUnknown');

  const subtreeStats = taskRunStatsSchema.parse(await historyRunStats(records, 'T2', 'subtree', cache));
  assert.deepEqual(bodyReads.at(-1), ['q2', 'q3', 'q6'], 'skips child owner run with resultHead (q5) as well');
  const allRuns = [r1, r2, r3, r4, r5, r6];
  const subtreeCanonical = sumUsage(allRuns.map(runUsageSource), null);
  const subtreeStarts = runningSinceOf(allRuns.map(r => runUsage(runUsageSource(r))));
  assert.equal(subtreeStats.runs, subtreeCanonical.runs);
  assert.equal(subtreeStats.ms, subtreeCanonical.runMs);
  assert.deepEqual(subtreeStats.tokens, subtreeCanonical.tokens);
  assert.equal(subtreeStats.tokensUnknown, subtreeCanonical.tokensUnknown);
  assert.deepEqual(subtreeStats.runningSince, subtreeStarts);
  assert.equal(subtreeStats.usesUnknown, 3, 'non-live witnessed runs across subtree (R1, R2, R5)');
  assert.equal(subtreeStats.models.reduce((sum, m) => sum + m.ms, 0), subtreeStats.ms);
  assert.deepEqual(
    subtreeStats.models.flatMap(m => m.runningSince).sort((a, b) => a - b),
    subtreeStats.runningSince,
  );
  assert.ok(subtreeStats.models.some(m => m.role === 'member'));
  assert.ok(subtreeStats.models.some(m => m.role === 'childMember' && m.tokens === null && m.runningSince.length === 1));
});

test('historyTurnOf resolves follow-up requests and relayed message origins to their History turn key', async () => {
  const main: TaskActor = { kind: 'main', provider: 'codex', conversationId: 'space', message: 'screen-msg-2' };
  const task = {
    ...bundle('T2', 'P1', [report('rep-1', 5, 'R1')]),
    placements: [place('T2', 'owner')],
    requests: [
      request('q1', 'T2', 'owner', 1, human, 'R1'),
      request('q2', 'T2', 'owner', 3, human, 'R2'),
      request('q3', 'T2', 'owner', 7, main, 'R3'),
    ],
    runs: [
      run('R1', 'T2', 'owner', 'q1', 1, 5),
      run('R2', 'T2', 'owner', 'q2', 3, 4),
      run('R3', 'T2', 'owner', 'q3', 7, 9),
    ],
  };
  const point = frame(new FakeRecords([bundle('P1'), task]));
  const history = new ProjectedHistory();
  const index = await history.turnIndex(point, 'T2');
  assert.deepEqual(Object.keys(index.turns).sort(), ['q1', 'q3']);
  assert.equal(await history.historyTurnOf(point, 'T2', 'q1', at(1)), 'q1');
  assert.equal(await history.historyTurnOf(point, 'T2', 'q2', at(3)), 'q1');
  assert.equal(await history.historyTurnOf(point, 'T2', 'q3', at(7)), 'q3');
  assert.equal(await history.historyTurnOf(point, 'T2', 'screen-msg-2', at(7)), 'q3');
});

test('turnIndex expands a page to reach an older requested turn key while preserving contiguous pagination', async () => {
  const logs = [];
  const requests = [];
  const runs = [];
  for (let i = 1; i <= 45; i++) {
    const start = i * 10;
    requests.push(request(`q${i}`, 'T3', 'owner', start, human, `R${i}`));
    runs.push(run(`R${i}`, 'T3', 'owner', `q${i}`, start, start + 5));
    logs.push(report(`rep-${i}`, start + 5, `R${i}`));
  }
  const task = { ...bundle('T3', 'P1', logs), placements: [place('T3', 'owner')], requests, runs };
  const point = frame(new FakeRecords([bundle('P1'), task]));
  const history = new ProjectedHistory();

  // Default page returns the latest 20 turns (q45..q26).
  const first = await history.turnIndex(point, 'T3');
  assert.equal(Object.keys(first.turns).length, 20);
  assert.equal(first.nextBefore, 26);
  assert.ok(!Object.hasOwn(first.turns, 'q2'));

  // Requesting include=q2 on the initial read returns q45..q2 in one response with nextBefore=2.
  const direct = await history.turnIndex(point, 'T3', undefined, 'q2');
  assert.equal(Object.keys(direct.turns).length, 44);
  assert.equal(direct.nextBefore, 2);
  assert.ok(Object.hasOwn(direct.turns, 'q2'));
  assert.ok(!Object.hasOwn(direct.turns, 'q1'));

  // Continuing from before=26 with include=q2 expands past the 20-turn window to q25..q2, and the next page returns q1 without gaps.
  const resumed = await history.turnIndex(point, 'T3', 26, 'q2');
  assert.equal(Object.keys(resumed.turns).length, 24);
  assert.equal(Object.keys(resumed.turns)[0], 'q25');
  assert.equal(Object.keys(resumed.turns).at(-1), 'q2');
  assert.equal(resumed.nextBefore, 2);
  const tail = await history.turnIndex(point, 'T3', 2, 'q2');
  assert.deepEqual(Object.keys(tail.turns), ['q1']);
  assert.equal(tail.nextBefore, null);

  // An unknown include key falls back to the normal 20-turn window.
  const unknown = await history.turnIndex(point, 'T3', undefined, 'missing');
  assert.equal(Object.keys(unknown.turns).length, 20);
  assert.equal(unknown.nextBefore, 26);
});
