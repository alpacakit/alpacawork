import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AGENT_RUNTIME_ADAPTERS } from '@alpacawork/backend/test-dist/agents/registry.js';
import { TallyParser } from '@alpacawork/backend/test-dist/agents/adapters/tally.js';
import { OutputActivityReader, readRunActivity } from '@alpacawork/backend/test-dist/runs/activity.js';
import { AgentInputReceipts } from '@alpacawork/backend/test-dist/runs/input.js';
import { RunStepIndex } from '@alpacawork/backend/test-dist/runs/run-steps.js';
import { RUN_FILES, runActivityViewSchema, runOutputSpeed } from '@alpacawork/contract/run';

test('Claude measures model delta usage from message start and keeps only recent output in activity', t => {
  const folder = mkdtempSync(join(tmpdir(), 'alpacawork-output-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const stdout = join(folder, RUN_FILES.stdout), activityFile = join(folder, RUN_FILES.activity);
  writeFileSync(stdout, '');
  let second = 100;
  const reader = new OutputActivityReader(AGENT_RUNTIME_ADAPTERS.claude, () => second * 1000);
  const append = (at: number, row: object) => {
    second = at;
    appendFileSync(stdout, JSON.stringify(row) + '\n');
    reader.poll(folder);
  };
  const stream = (id: string, event: object, parent: string | null = null) => ({
    type: 'stream_event', event, session_id: 'synthetic', parent_tool_use_id: parent, api_message_id: id,
  });
  const start = (id: string, parent: string | null = null) => stream(id, { type: 'message_start', message: { id } }, parent);
  const delta = (id: string, tokens: number, parent: string | null = null) =>
    stream(id, { type: 'message_delta', usage: { output_tokens: tokens } }, parent);
  const output = () => readRunActivity(folder)?.output;

  append(100, { type: 'command_lifecycle', state: 'started' });
  append(101, { type: 'assistant', message: { id: 'root', usage: { output_tokens: 16 } } });
  assert.equal(output(), undefined);
  append(101, { ...start('root'), timestamp: new Date(100_000).toISOString() });
  append(102, start('child', 'tool'));
  append(103, delta('root', 8));
  append(104, delta('child', 3, 'tool'));
  append(104, stream('child', { type: 'message_stop' }, 'tool'));
  append(105, delta('root', 12));
  append(106, delta('root', 12));
  append(107, stream('root', { type: 'message_stop' }));
  append(108, delta('root', 90));
  assert.deepEqual(output(), {
    buckets: [[100, 2], [101, 2], [102, 3], [103, 3], [104, 3], [105, 2]], lastActivityAt: 105,
  });

  append(109, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'done' }] } });
  assert.equal(output()?.lastActivityAt, 109);
  append(109, start('after-tool'));
  append(110, delta('after-tool', 6));
  assert.deepEqual(output()?.buckets.slice(-2), [[109, 3], [110, 3]]);
  append(111, start('after-idle'));

  const beforeIdle = statSync(activityFile, { bigint: true });
  second = 170;
  reader.poll(folder);
  assert.equal(statSync(activityFile, { bigint: true }).ino, beforeIdle.ino);
  assert.equal(statSync(activityFile, { bigint: true }).mtimeNs, beforeIdle.mtimeNs);
  append(175, delta('after-idle', 130));
  // 65 seconds at 2 a second: the minute kept holds its share, not the whole call.
  assert.deepEqual(output()?.buckets, Array.from({ length: 60 }, (_, index) => [116 + index, 2]));

  reader.finish(folder, 'done');
  assert.equal(output(), undefined);
});

test('Claude subagent output counts from its records beside the session, each call once and only from this Run', t => {
  const folder = mkdtempSync(join(tmpdir(), 'alpacawork-output-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // In a worktree, auto memory lies with the repository and the session's records with the worktree.
  const projects = join(folder, 'projects'), worktree = join(projects, 'worktree'), records = join(worktree, 'session', 'subagents');
  mkdirSync(join(projects, 'repository', 'memory'), { recursive: true });
  mkdirSync(records, { recursive: true });
  const time = (second: number) => new Date(second * 1000).toISOString();
  const call = (id: string, tokens: number, at: number) =>
    ({ type: 'assistant', timestamp: time(at), message: { id, usage: { output_tokens: tokens } } });
  const record = (name: string, ...rows: object[]) =>
    appendFileSync(join(records, name), rows.map(row => JSON.stringify(row) + '\n').join(''));
  // An earlier Run of the same session left this record.
  record('agent-old.jsonl', call('old', 500, 50));
  writeFileSync(join(folder, RUN_FILES.stdout), '');
  let second = 100;
  const reader = new OutputActivityReader(AGENT_RUNTIME_ADAPTERS.claude, () => second * 1000);
  const append = (at: number, row: object) => {
    second = at;
    appendFileSync(join(folder, RUN_FILES.stdout), JSON.stringify(row) + '\n');
    reader.poll(folder);
  };
  const buckets = () => readRunActivity(folder)?.output?.buckets;
  append(100, { type: 'system', subtype: 'init', session_id: 'session',
    memory_paths: { auto: join(projects, 'repository', 'memory') + '/' } });
  append(100, { type: 'command_lifecycle', state: 'started' });
  writeFileSync(join(worktree, 'session.jsonl'), '');
  // On stdout the subagent's call carries only its first count.
  append(101, { type: 'assistant', parent_tool_use_id: 'agent', session_id: 'session', message: { id: 'sub', usage: { output_tokens: 8 } } });
  record('agent-new.jsonl', { type: 'user', timestamp: time(101), message: { content: 'Write it' } },
    { ...call('sub', 40, 105), message: { id: 'sub', usage: { output_tokens: 40 }, content: [{ type: 'tool_use', id: 'a' }] } },
    { type: 'user', timestamp: time(105), message: { content: [{ type: 'tool_result', tool_use_id: 'a' }] } },
    { ...call('sub', 40, 105), message: { id: 'sub', usage: { output_tokens: 40 }, content: [{ type: 'tool_use', id: 'b' }] } });
  second = 105;
  reader.poll(folder);
  // Spread from the prompt to the end of the call; the stdout count and the earlier Run's record are left out.
  assert.deepEqual(buckets(), [[101, 8], [102, 8], [103, 8], [104, 8], [105, 8]]);

  // A fork copies the calls it was forked from: one from before this Run, and this Run's call with its first count.
  record('agent-fork.jsonl', call('before-run', 70, 90), call('sub', 5, 105),
    { type: 'user', timestamp: time(105), message: { content: 'Go on' } }, call('fork', 12, 107));
  record('agent-old.jsonl', { type: 'user', timestamp: time(106), message: { content: 'More' } }, call('again', 6, 107));
  second = 107;
  reader.poll(folder);
  assert.deepEqual(buckets()?.slice(-3), [[105, 8 + 4], [106, 4 + 3], [107, 4 + 3]]);
});

test('Claude partial stream leaves existing Run activity, receipts, outcome, steps and tally intact', async t => {
  const adapter = AGENT_RUNTIME_ADAPTERS.claude, session = 'synthetic';
  const events = [
    { type: 'command_lifecycle', state: 'started', command_uuid: 'input', session_id: session },
    { type: 'assistant', parent_tool_use_id: null, session_id: session, message: {
      usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 2 },
      content: [{ type: 'text', text: 'Measuring catalog' }, { type: 'tool_use', id: 'tool', name: 'Bash', input: { command: 'cat catalog.txt' } }],
    } },
    { type: 'user', session_id: session, message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'Found' }] } },
    { type: 'result', session_id: session, is_error: true, result: "You've hit your weekly limit",
      modelUsage: { synthetic: { inputTokens: 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 9 } } },
  ];
  const delta = { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Synthetic' } };
  const noise = { type: 'stream_event', event: delta, session_id: session };
  const reordered = { event: delta, type: 'stream_event', session_id: session };
  const read = async (rows: object[]) => {
    const folder = mkdtempSync(join(tmpdir(), 'alpacawork-output-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    writeFileSync(join(folder, RUN_FILES.stdout), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    new OutputActivityReader(adapter, () => 100_000).poll(folder);
    const receipts = new AgentInputReceipts(adapter.input, adapter.skipOutputLine);
    receipts.watch('input', 'run');
    const inputs = receipts.poll(folder, session);
    const outcome = adapter.read({ mode: 'start', session, compaction: null }, folder, { code: 0, signal: null });
    const index = new RunStepIndex(folder, adapter);
    await index.update('failed');
    const tally = new TallyParser('claude', 'claude', session);
    for (const row of rows) tally.observe(row);
    return { activity: readRunActivity(folder), inputs, working: receipts.working, outcome, steps: index.since(0).steps, tally: tally.finish('complete') };
  };
  const before = await read(events);
  assert.equal(before.outcome.toolsSettled, true);
  assert.equal(before.steps[0]?.state, 'done');
  assert.deepEqual(await read(events.flatMap(row => [noise, row, reordered])), before);
});

test('bridge live output reaches the screen payload independently of the terminal total', t => {
  const folder = mkdtempSync(join(tmpdir(), 'alpacawork-output-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, RUN_FILES.stdout), [
    { type: 'turn.started' },
    { type: 'item.completed', item: { type: 'agent_message', text: 'Measured reply' } },
    { type: 'model.output', tokens: 5 },
    { type: 'model.output', tokens: -1 },
    { type: 'turn.completed', usage: { scope: 'run', counters: { output: 40 } } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  new OutputActivityReader(AGENT_RUNTIME_ADAPTERS.codex, () => 100_000).poll(folder);
  const activity = runActivityViewSchema.parse(readRunActivity(folder));
  assert.equal(activity.note?.text, 'Measured reply');
  assert.deepEqual(activity.output, { buckets: [[100, 5]], lastActivityAt: 100 });
});

test('display sums Runs, holds the latest 5 seconds of output, steps bars with the clock, and ages out a minute', () => {
  const speed = (buckets: [number, number][], now: number, lastActivityAt = buckets.at(-1)![0]) =>
    runOutputSpeed([{ buckets, lastActivityAt }], now);
  const bars = (at: Record<number, number>) => Array.from({ length: 12 }, (_, index) => at[index] ?? 0);
  assert.equal(runOutputSpeed([undefined, null], 100), null);
  // Runs add up; output older than the minute and, in a reader's clock ahead, future output do not count.
  const first = { buckets: [[40, 1000], [41, 10], [95, 10], [96, 3], [100, 12], [101, 1000]] as [number, number][], lastActivityAt: 100 };
  const second = { buckets: [[98, 5]] as [number, number][], lastActivityAt: 99 };
  assert.deepEqual(runOutputSpeed([first, undefined, second], 100), {
    rate: (10 + 3 + 12) / 3 + 5, bars: bars({ 10: 3.6, 11: 2.4 }), live: true,
  });
  // A short call reads at its own speed, and the waits between calls do not slow it down.
  assert.equal(speed([[80, 74]], 80)?.rate, 74);
  assert.equal(speed([[70, 60], [80, 100], [85, 80]], 86)?.rate, 80);
  // It holds, not live, while the next call runs, until its output leaves the bars.
  assert.deepEqual(speed([[86, 25], [90, 25]], 100), { rate: 25, bars: bars({ 8: 5, 9: 5 }), live: false });
  assert.deepEqual(speed([[96, 5]], 154), { rate: 5, bars: bars({ 0: 1 }), live: false });
  assert.deepEqual(speed([[96, 5]], 155), { rate: 0, bars: bars({}), live: false });
  assert.deepEqual(speed([[100, 5]], 160), { rate: 0, bars: bars({}), live: false });
  // A bar keeps its counts between the clock's 5-second steps.
  for (const now of [105, 106, 107, 108, 109]) assert.deepEqual(speed([[96, 5], [104, 10]], now)?.bars, bars({ 9: 1, 10: 2 }));
  // A reader whose clock is behind the server's still counts the newest seconds.
  assert.deepEqual(speed([[105, 10]], 100), { rate: 10, bars: bars({ 11: 2 }), live: true });
});
