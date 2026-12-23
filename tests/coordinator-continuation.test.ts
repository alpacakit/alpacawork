import { seedModelRoots } from './helpers/model-rules-fixture.ts';
import { test, type TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { RunStore } from '@alpacawork/runs';
import { initializeControlFixture } from './helpers/control-fixture.ts';
import assert from 'node:assert/strict';
import type { AiRow } from '@alpacawork/contract';
import { RUN_FILES, runFolder, type CoordinatorRunRecord } from '@alpacawork/contract/run';
import { optionsBase } from '@alpacawork/contract/agent-adapters';
import { resolveAgentLaunchArgv } from '@alpacawork/contract/agent-launch';
import { stringify } from 'yaml';
import { coordinatorLaunchSnapshot, parseAgentsSettings } from '@alpacawork/backend/test-dist/agents-settings.js';
import { automaticCoordinatorReset, coordinatorInputText, coordinatorLaunchFor, coordinatorTurnNumber, prepareCoordinatorStart, readCoordinatorContext } from '@alpacawork/backend/test-dist/coordinator/continuation.js';
import { view } from '@alpacawork/backend/test-dist/coordinator/conversation-view.js';
import { aiHolds } from '@alpacawork/backend/test-dist/runs/ai-holds.js';
import { assertSkillInvocations } from '@alpacawork/backend/test-dist/coordinator/skill-invocations.js';

import { reserveCoordinatorReset, startCoordinatorReset } from '@alpacawork/backend/test-dist/coordinator/resets.js';

type Observation = Pick<CoordinatorRunRecord, 'state' | 'started_at' | 'ended_at' | 'availability' | 'session'>
  & { row: AiRow };
const iso = (at: number) => new Date(at).toISOString();

function historyFixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'coordinator-continuation-'));
  initializeControlFixture(root);
  const store = new RunStore(root, { busyTimeoutMs: 1000 });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const baseline = parseAgentsSettings(stringify({ agents: { sample: { adapter: 'claude', command: process.execPath } } }));
  const template = coordinatorLaunchSnapshot(baseline, 'sample', 'start', '/bin');
  assert.ok(template.ok);
  const db = store.connection;
  return { db, store, history(observations: readonly Observation[]) {
    const id = randomUUID();
    const runs = store.write(tx => {
      const at = iso(0);
      db.prepare('INSERT INTO coordinator_conversations(id,started_at,cleared_at) VALUES (?,?,?)').run(id, at, at);
      return observations.map(observation => {
        const requestId = randomUUID();
        tx.insertConversationRequest({ id: requestId, conversationId: id, headRunId: null, mode: 'new',
          body: 'Synthetic message', deliveryState: 'queued', submittedAt: observation.started_at ?? at });
        const run = tx.createCoordinatorRun({ conversationId: id, requestId, agent: observation.row.agent, resumes: null,
          session: observation.session, cwd: root, launch: { ...template.launch, values: observation.row.values },
          message: { context: null, intent: null, attachments: [] } }, 'Synthetic message');
        if (observation.state === 'queued') return run;
        tx.update({ ...run, state: 'running', started_at: observation.started_at });
        if (observation.state === 'succeeded' || observation.state === 'failed') tx.finish({ ...run, ...observationFields(observation) },
          observation.state === 'succeeded' ? { state: 'present', text: 'Synthetic reply' } : { state: 'missing', text: null });
        return tx.runtimeGet(run.id)!;
      });
    });
    return { id, runs };
  }, write: store.write.bind(store) };
}

test('the coordinator view publishes the recorded cause when the diagnostic reports a different limit', t => {
  const fixture = historyFixture(t);
  const session = 'synthetic-session', message = 'Weekly usage limit reached';
  const { id, runs: [run] } = fixture.history([{ row: { agent: 'sample', values: {} },
    state: 'failed', started_at: iso(1000), ended_at: iso(2000), session: { provider: null, id: session },
    availability: { cause: 'session_limit' } }]);
  const folder = runFolder(fixture.store.root, run!.id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, RUN_FILES.stdout), JSON.stringify({ type: 'result', session_id: session, is_error: true, result: message,
    api_error: 'usage_limit_reached', api_error_params: { rate_limit_info: { rateLimitType: 'seven_day', resetsAt: 981244800 } } }) + '\n');
  const [turn] = view(fixture.db, fixture.store, { id }, new Set(), []).turns;
  assert.deepEqual(turn?.errorCause, { cause: 'session_limit' });
  assert.deepEqual(turn?.failure, { message });
});

function observationFields({ state, started_at, ended_at, availability }: Observation) {
  return { state, started_at, ended_at, ...(availability ? { availability } : {}), reason: state === 'failed' ? 'exit' as const : null };
}

test('only a success that started after a limit was seen lifts it', t => {
  const fixture = historyFixture(t), row = { agent: 'sample', values: {} };
  const session = (id: string) => ({ provider: null, id });
  // A success that ran beside the limited Run and started before its limit was seen says nothing of the limit.
  fixture.history([
    { row, state: 'failed', started_at: iso(1000), ended_at: iso(5000), session: session('a'), availability: { cause: 'session_limit' } },
    { row, state: 'succeeded', started_at: iso(2000), ended_at: iso(3000), session: session('b'), availability: undefined }]);
  assert.deepEqual(aiHolds(fixture.db, 60_000).map(hold => [hold.agent, hold.availability.cause]), [['sample', 'session_limit']]);
  fixture.history([{ row, state: 'succeeded', started_at: iso(6000), ended_at: iso(7000), session: session('c'), availability: undefined }]);
  assert.deepEqual(aiHolds(fixture.db, 60_000), []);
});

test('the next coordinator turn follows the saved order and the latest observed limits', t => {
  const row = (agent: string, model: string): AiRow => ({ agent, values: { model, effort: null } });
  const first = row('first', 'one'), second = row('second', 'two'), revised = row('second', 'one'), last = row('last', 'one');
  const task = row('task', 'two'), unavailable = row('unavailable', 'one');
  const setting = { adapter: 'claude', command: process.execPath, params: { model: ['one', 'two'], effort: [] } };
  const agents = { first: setting, second: setting, last: setting, task: setting,
    unavailable: { ...setting, command: '/nonexistent-alpacawork-fixture-command' } };
  const run = (id: number, row: AiRow, cause?: 'session_limit' | 'model_capacity'): Observation => ({
    row, state: cause ? 'failed' : 'succeeded', started_at: iso(id * 1000), ended_at: iso(id * 1000 + 1),
    session: { provider: row.agent, id: 'thread' }, ...(cause ? { availability: { cause } } : {}),
  });
  const limited = run(1, first, 'session_limit'), resumed = run(2, second);
  const failed = { ...run(2, first), state: 'failed' } as const;
  const priorEffort = run(3, { agent: 'second', values: { model: 'two', effort: 'low' } });
  const withoutEffort = { ...agents, second: { ...setting, params: { model: ['one', 'two'] },
    options: { base: optionsBase('claude'), start: '--model {model} --session-id {session}', resume: '--model {model} --resume {session}' } } };
  const noEffort = { agent: second.agent, values: { model: 'two' } };
  const oldModel = { agent: second.agent, values: { model: 'one' } };
  const startModelOnly = { ...withoutEffort, second: { ...withoutEffort.second,
    options: { ...withoutEffort.second.options, resume: '--resume {session}' } } };
  const suppressedEffort = { ...agents, first: { ...setting, params: { ...setting.params, effort: ['low', 'high'] }, without: { one: ['effort'] } } };
  const low = { agent: first.agent, values: { model: 'one', effort: 'low' } };
  const high = { agent: first.agent, values: { model: 'one', effort: 'high' } };
  const cases = [
    { name: 'new conversation', rows: [first, second, last], runs: [], selected: first, continued: null, following: [second, last] },
    { name: 'leaving the limited primary for a spare', rows: [first, second, last], runs: [limited],
      selected: second, continued: null, following: [last], reset: 'fallback' },
    { name: 'returning from a spare when the primary limit clears', rows: [first, second, last], runs: [limited, resumed],
      selected: first, continued: null, following: [second, last], reset: 'recovered', now: 3_602_000 },
    { name: 'the same AI cannot resume after ordinary failure', rows: [first, second], runs: [failed],
      selected: first, continued: null, following: [second], reset: 'unresumable' },
    { name: 'current fallback', rows: [first, second, last], runs: [limited, resumed], selected: second, continued: resumed, following: [last] },
    // The held row stays among its reserves: whether it is still held is judged when this one fails.
    { name: 'new row above the exhausted one', rows: [last, first, second], runs: [limited, resumed], selected: last, continued: null, following: [first, second], reset: 'recovered' },
    { name: 'moving an untried row first', rows: [last, second], runs: [resumed], selected: last, continued: null, following: [second], reset: 'recovered' },
    { name: 'new values for the same agent', rows: [revised, last], runs: [resumed], selected: revised, continued: null, following: [last], modelArg: 'one', reset: 'another_ai' },
    { name: 'a changed model that resume cannot pass starts a new session', profiles: startModelOnly, rows: [noEffort, last],
      runs: [run(3, oldModel)], selected: noEffort, continued: null, following: [last], modelArg: 'two', reset: 'another_ai' },
    { name: 'resume can keep the same model without an option for it', profiles: startModelOnly, rows: [noEffort, last],
      runs: [run(2, noEffort)], selected: noEffort, continued: run(2, noEffort), following: [last] },
    { name: 'a duplicate exhausted row with a different suppressed value', profiles: suppressedEffort,
      rows: [low, second, high], runs: [run(1, low, 'session_limit'), resumed], selected: second, continued: resumed, following: [] },
    { name: 'reordering equivalent rows does not retry an exhausted launch', profiles: suppressedEffort,
      rows: [high, second, low], runs: [run(1, low, 'session_limit'), resumed], selected: second, continued: resumed, following: [] },
    { name: 'all rows exhausted', rows: [first, second], runs: [limited, run(4, second, 'model_capacity')], selected: first, continued: null, following: [second], reset: 'recovered' },
    { name: 'a success with equivalent effective values clears a limit behind the current head',
      profiles: suppressedEffort, rows: [low, second], runs: [run(1, low, 'session_limit'), run(2, high), run(3, second)],
      selected: low, continued: null, following: [second], reset: 'recovered' },
    { name: 'a success on another model of the same AI lifts its plan limit',
      rows: [first, second, last], runs: [limited, run(2, { ...first, values: { model: 'two', effort: null } }), resumed],
      selected: first, continued: null, following: [second, last], reset: 'recovered' },
    { name: 'a model at capacity leaves the other models of the same AI usable',
      rows: [first, { ...first, values: { model: 'two', effort: null } }, last], runs: [run(1, first, 'model_capacity')],
      selected: { ...first, values: { model: 'two', effort: null } }, continued: null, following: [last], reset: 'fallback' },
    { name: 'queued work does not replace the running or answered predecessor', rows: [second, last],
      runs: [resumed, { ...run(3, last), state: 'queued' as const, started_at: null, ended_at: null }],
      selected: second, continued: resumed, following: [last] },
    { name: 'a more recent success clears a recorded limit', rows: [first, second], runs: [limited, run(5, first)], selected: first, continued: run(5, first), following: [second] },
    { name: 'an exhausted row and an unavailable current agent are skipped', rows: [first, unavailable, last],
      runs: [limited, run(2, unavailable)], selected: last, continued: null, following: [], reset: 'another_ai' },
    { name: 'the primary cannot launch', rows: [unavailable, second], runs: [run(1, unavailable)],
      selected: second, continued: null, following: [], reset: 'fallback' },
    { name: 'replacing an AI that is no longer in the stack', rows: [first, last], runs: [resumed],
      selected: first, continued: null, following: [last], reset: 'another_ai' },
    { name: 'removed effort starts a new session on the same agent', profiles: withoutEffort, rows: [noEffort, last],
      runs: [priorEffort], selected: noEffort, continued: null, following: [last], reset: 'unresumable' },
    { name: 'no enabled agents', rows: [], runs: [resumed], selected: null, continued: null, following: [] },
  ];
  for (const { name, profiles, rows, runs, selected, continued, following, modelArg, reset, now = 60_000 } of cases) {
    const enabled = new Set(rows.map(row => row.agent));
    const configured = Object.fromEntries(Object.entries(profiles ?? agents).map(([name, profile]) =>
      [name, enabled.has(name) ? profile : { ...profile, enabled: false }]));
    const settings = parseAgentsSettings(stringify({ agents: configured }, { aliasDuplicateObjects: false }));
    // Limits are shared by the whole workspace, so each case starts from its own.
    const fixture = historyFixture(t), history = fixture.history(runs);
    seedModelRoots(fixture.db, { tasks: [task], coordinator: rows });
    const next = coordinatorLaunchFor(fixture.db, settings, history.id, null, '/bin', now);
    assert.deepEqual(next.row, selected, name);
    if (next.row === null) {
      assert.equal(next.error.reason?.kind, 'no_configured_agents', name);
      continue;
    }
    assert.equal(next.continued?.id ?? null, continued ? history.runs[runs.findIndex(run => run.started_at === continued.started_at && run.row === continued.row)]?.id : null, name);
    assert.equal(next.kind === 'start' ? next.reset?.kind : undefined, reset, name);
    assert.deepEqual(next.launch.values, selected?.values, name);
    assert.deepEqual(next.following, following, name);
    if (modelArg) {
      const argv = resolveAgentLaunchArgv(next.launch, { session: 'fixture-session' });
      assert.equal(argv[argv.indexOf('--model') + 1], modelArg, name);
    }
  }
});

test('an unsaved coordinator stack starts with the task default and includes other enabled agents', t => {
  const claude = { command: process.execPath };
  const codex = { command: process.execPath };
  const agents = { skipped: { adapter: 'claude', enabled: false }, claude, codex };
  const aiStack = [{ agent: 'codex', values: { model: 'gpt-6.3-astra', effort: 'medium', fast: 'fast' } }];
  const codexStart = { agent: 'codex', values: { model: 'gpt-6.2-sol', effort: 'low', fast: null } };
  const claudeStart = { agent: 'claude', values: { model: 'opus', effort: 'low' } };
  const claudeMedium = { agent: 'claude', values: { model: 'opus', effort: 'medium' } };
  const cases = [
    { name: 'uses the task default order as saved', config: { agents, aiStack }, selected: aiStack[0]!, following: [claudeStart] },
    { name: 'uses the first enabled agent without a task stack', config: { agents }, selected: claudeStart, following: [codexStart] },
    { name: 'uses the first enabled agent with an empty task stack', config: { agents, aiStack: [] }, selected: claudeStart, following: [codexStart] },
    { name: 'keeps the starting effort when low is not offered',
      config: { agents: { claude: { ...claude, params: { model: ['opus'], effort: ['medium', 'high'] } } } }, selected: claudeMedium },
    { name: 'keeps the latent starting value when the first model does not use effort',
      config: { agents: { claude: { ...claude, params: { model: ['opus'], effort: ['medium', 'high', 'low'] }, without: { opus: ['effort'] } } } }, selected: claudeMedium },
    { name: 'no enabled agents', config: { agents: { skipped: agents.skipped } }, selected: null },
  ];
  for (const { name, config, selected, following } of cases) {
    const { aiStack: tasks, ...settingsInput } = config;
    const settings = parseAgentsSettings(stringify(settingsInput));
    const fixture = historyFixture(t), history = fixture.history([]);
    seedModelRoots(fixture.db, { tasks });
    const next = coordinatorLaunchFor(fixture.db, settings, history.id, null, '/bin');
    assert.deepEqual(next.row, selected, name);
    if (next.row === null) {
      assert.equal(next.error.reason?.kind, 'no_configured_agents', name);
    } else {
      assert.deepEqual(next.launch.values, selected?.values, name);
      assert.deepEqual(next.following, following ?? [], name);
    }
  }
});

test('the automatic reset uses a known fill', () => {
  const policy = { tokens: 200_000, percent: 50, floorTokens: 0, floorPercent: 80 };
  const floored = { tokens: 300_000, percent: 50, floorTokens: 200_000, floorPercent: 80 };
  const at = '2026-11-01T00:00:00Z';
  const context = (usedTokens: number | null, windowTokens: number | null) =>
    ({ observedAt: at, usedTokens, windowTokens, windowFrom: null, compacted: false });
  assert.equal(automaticCoordinatorReset(context(null, 100), policy), null);
  assert.equal(automaticCoordinatorReset(context(49, 100), policy), null);
  assert.deepEqual(automaticCoordinatorReset(context(50, 100), policy), { kind: 'context', over: { percent: 50 } });
  assert.equal(automaticCoordinatorReset(context(199_999, null), policy), null);
  assert.deepEqual(automaticCoordinatorReset(context(200_000, null), policy), { kind: 'context', over: { tokens: 200_000 } });
  assert.equal(automaticCoordinatorReset(context(129_200, 258_400), floored), null);
  assert.deepEqual(automaticCoordinatorReset(context(200_000, 258_400), floored), { kind: 'context', over: { tokens: 200_000 } });
  assert.deepEqual(automaticCoordinatorReset(context(160_000, 200_000), floored), { kind: 'context', over: { percent: 80 } });
});

test('the DB decision keeps a plan limit only until the reported reset or the default cooldown', t => {
  const fixture = historyFixture(t), other = historyFixture(t);
  const primary = { agent: 'first', values: {} }, spare = { agent: 'second', values: {} };
  const setting = { adapter: 'claude', command: process.execPath, params: {} };
  const config = parseAgentsSettings(stringify({ agents: { first: setting, second: setting } },
    { aliasDuplicateObjects: false }));
  const at = '2026-11-01T00:00:00Z', reset = '2026-11-01T00:10:00Z';
  for (const workspace of [fixture, other]) seedModelRoots(workspace.db, { coordinator: [primary, spare] });
  const failed = { row: primary, state: 'failed', started_at: at, ended_at: at, session: null } as const;
  for (const [workspace, history, until] of [
    [fixture, fixture.history([{ ...failed, availability: { cause: 'session_limit', resetsAt: reset } }]), Date.parse(reset)],
    [other, other.history([{ ...failed, availability: { cause: 'session_limit' } }]), Date.parse(at) + 3_600_000],
  ] as const) {
    assert.equal(coordinatorLaunchFor(workspace.db, config, history.id, null, '/bin', until - 1).row?.agent, 'second');
    assert.equal(coordinatorLaunchFor(workspace.db, config, history.id, null, '/bin', until).row?.agent, 'first');
  }
});

test('a pending reset prevents resuming and its first turn defines the next segment', t => {
  const fixture = historyFixture(t);
  const settings = parseAgentsSettings(stringify({ agents: { sample: { adapter: 'claude', command: process.execPath, params: { effort: ['low'] } } } }));
  const launch = coordinatorLaunchSnapshot(settings, 'sample', 'start', '/bin');
  assert.ok(launch.ok);
  const row = { agent: 'sample', values: { ...launch.launch.values, effort: 'low' } };
  seedModelRoots(fixture.db, { coordinator: [row] });
  const history = fixture.history([
    { row, state: 'succeeded', started_at: iso(1000), ended_at: iso(1500), session: { provider: 'sample', id: 'earlier' } },
    { row, state: 'queued', started_at: null, ended_at: null, session: { provider: 'sample', id: 'later' } },
  ]);
  const [previous, first] = history.runs;
  assert.ok(previous?.role === 'coordinator' && first?.role === 'coordinator');
  const turn = coordinatorTurnNumber(fixture.db, first.requestId);
  const decide = (before: number | null) => coordinatorLaunchFor(fixture.db, settings, history.id, before, '/bin');
  assert.equal(decide(turn).continued?.id, previous.id);
  const pending = fixture.write(() => reserveCoordinatorReset(fixture.db, history.id, { kind: 'asked' }, iso(2000)));
  const resetting = decide(turn);
  assert.equal(resetting.kind, 'start');
  assert.equal(resetting.reset?.kind, 'asked');
  fixture.write(tx => {
    startCoordinatorReset(fixture.db, pending, first);
    tx.update({ ...first, state: 'running', started_at: iso(2000) });
  });
  assert.equal(decide(turn).continued, null);
  assert.equal(decide(null).continued?.id, first.id);
});

test('readCoordinatorContext reads only the open conversation after the memo and handles empty state', t => {
  const fixture = historyFixture(t);
  // No open conversation yet (even after cleared ones exist).
  assert.deepEqual(readCoordinatorContext(fixture.db), { memo: null, messages: [], truncated: false });
  fixture.history([{ row: { agent: 'sample', values: {} }, state: 'succeeded', started_at: iso(1000), ended_at: iso(1500), session: null }]);
  assert.deepEqual(readCoordinatorContext(fixture.db), { memo: null, messages: [], truncated: false });

  const openId = randomUUID();
  fixture.write(tx => {
    fixture.db.prepare('INSERT INTO coordinator_conversations(id,started_at,memo_text,memo_updated_at,memo_through_turn_no) VALUES (?,?,?,?,?)')
      .run(openId, iso(2000), 'Remember the release freeze', iso(3500), 2);
    const add = (body: string, at: string, deliveryState: 'queued' | 'aborted' = 'queued') =>
      tx.insertConversationRequest({ id: randomUUID(), conversationId: openId, headRunId: null, mode: 'new', body, deliveryState, submittedAt: at });
    add('Turn 1 (covered by memo)', iso(2100));
    add('Turn 2 (covered by memo)', iso(2200));
    add('Turn 3 (after memo)', iso(4000));
    add('Turn 4 (aborted)', iso(4100), 'aborted');
    add('Turn 5 (latest)', iso(4200));
  });

  assert.deepEqual(readCoordinatorContext(fixture.db), {
    memo: { text: 'Remember the release freeze', updatedAt: iso(3500) },
    messages: [
      { at: iso(4000), text: 'Turn 3 (after memo)' },
      { at: iso(4200), text: 'Turn 5 (latest)' },
    ],
    truncated: false,
  });
});

test('readCoordinatorContext skips oversized messages while keeping older ones that fit and marks truncated', t => {
  const countFixture = historyFixture(t);
  const countId = randomUUID();
  countFixture.write(tx => {
    countFixture.db.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES (?,?)').run(countId, iso(1000));
    for (let i = 1; i <= 10; i++) {
      tx.insertConversationRequest({ id: randomUUID(), conversationId: countId, headRunId: null, mode: 'new',
        body: `Message ${i}`, deliveryState: 'queued', submittedAt: iso(1000 + i * 100) });
    }
  });
  const byCount = readCoordinatorContext(countFixture.db);
  assert.equal(byCount.truncated, true);
  assert.deepEqual(byCount.messages.map(m => m.text), [
    'Message 3', 'Message 4', 'Message 5', 'Message 6', 'Message 7', 'Message 8', 'Message 9', 'Message 10',
  ]);

  const byteFixture = historyFixture(t);
  const byteId = randomUUID();
  const large = 'x'.repeat(5000);
  const newest = 'y'.repeat(4000);
  byteFixture.write(tx => {
    byteFixture.db.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES (?,?)').run(byteId, iso(1000));
    tx.insertConversationRequest({ id: randomUUID(), conversationId: byteId, headRunId: null, mode: 'new',
      body: 'tiny older message', deliveryState: 'queued', submittedAt: iso(1100) });
    tx.insertConversationRequest({ id: randomUUID(), conversationId: byteId, headRunId: null, mode: 'new',
      body: large, deliveryState: 'queued', submittedAt: iso(1200) });
    tx.insertConversationRequest({ id: randomUUID(), conversationId: byteId, headRunId: null, mode: 'new',
      body: newest, deliveryState: 'queued', submittedAt: iso(1300) });
  });
  const byBytes = readCoordinatorContext(byteFixture.db);
  assert.equal(byBytes.truncated, true);
  // Skips the message that exceeds the remaining 8 KiB budget while keeping older messages that still fit.
  assert.deepEqual(byBytes.messages, [
    { at: iso(1100), text: 'tiny older message' },
    { at: iso(1300), text: newest },
  ]);
});

test('prepareCoordinatorStart skips oversized earlier messages without dropping older history', t => {
  const fixture = historyFixture(t);
  const id = randomUUID();
  const oversized = 'z'.repeat(9000);
  fixture.write(tx => {
    fixture.db.prepare('INSERT INTO coordinator_conversations(id,started_at) VALUES (?,?)').run(id, iso(1000));
    const add = (body: string, at: string) =>
      tx.insertConversationRequest({ id: randomUUID(), conversationId: id, headRunId: null, mode: 'new',
        body, deliveryState: 'queued', submittedAt: at });
    add('old-1', iso(1100));
    add('old-2', iso(1200));
    add(oversized, iso(1300));
    add('new-1', iso(1400));
  });

  // Oversized message in the middle: both older messages and the newer one stay in <earlier-user-messages>.
  const withMiddleGap = prepareCoordinatorStart(fixture.db, id, 5, [{ language: '', text: 'Current turn' }], 'claude');
  assert.ok(withMiddleGap);
  assert.match(withMiddleGap, /<earlier-user-messages>\n"old-1"\n"old-2"\n"new-1"\n<\/earlier-user-messages>/);

  // Oversized message as the latest prior turn (before turn 4): older messages before it still appear.
  const withLatestOversized = prepareCoordinatorStart(fixture.db, id, 4, [{ language: '', text: 'Current turn' }], 'claude');
  assert.ok(withLatestOversized);
  assert.match(withLatestOversized, /<earlier-user-messages>\n"old-1"\n"old-2"\n<\/earlier-user-messages>/);
});

test('a leading skill command precedes the role and language instructions in a new turn', t => {
  const fixture = historyFixture(t);
  const { id } = fixture.history([]);
  const text = 'Use /skill:preview to check the layout.';
  const input = { language: 'Reply in Japanese.', text, body: { offset: 0, text, skills: ['preview'], invocation: '/skill:' as const } };
  const start = prepareCoordinatorStart(fixture.db, id, 1, [input], 'pi')!;
  assert.match(start, /^\/skill:preview Reply in Japanese\.\nYou are the workspace coordinator\./);
  assert.equal(start.split('/skill:preview').length, 2);
  assert.equal(coordinatorInputText(input, 'pi'), '/skill:preview Reply in Japanese.\nUse preview to check the layout.');
  assert.equal(coordinatorInputText({ ...input, body: { ...input.body, offset: 1 } }, 'pi'), `Reply in Japanese.\n${text}`);
  assert.throws(() => assertSkillInvocations('pi', '/skill:one /skill:two', ['one', 'two']), { reason: { kind: 'one_skill_command_per_message' } });
});
