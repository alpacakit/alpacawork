import { spawnSync } from 'node:child_process';
import { AGENT_RUNTIME_ADAPTERS } from '@alpacawork/backend/test-dist/agents/registry.js';
import { readRunFailure } from '@alpacawork/backend/test-dist/runs/error-cause.js';
import { readEnd } from '@alpacawork/backend/test-dist/runs/result-observation.js';
import { TallyParser } from '@alpacawork/backend/test-dist/agents/adapters/tally.js';
import { runFolder, RUN_FILES } from '@alpacawork/contract/run';
import { RUN_FAILURE_MESSAGE_LIMIT } from '@alpacawork/contract/run-failure';
import { AGENT_CHECK_MS } from '@alpacawork/contract';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnBridge } from './helpers/bridge-process.ts';
import { assertInputOutcomes } from './fixtures/input-outcomes.ts';

const entry = join(import.meta.dirname, '../apps/agent-cli/dist/cli.js');
const peer = new URL('./fixtures/fake-agy.mjs', import.meta.url).href;

function provider(t: TestContext) {
  const area = mkdtempSync(join(tmpdir(), 'alpacawork-agy-'));
  const binary = join(area, 'agy');
  writeFileSync(binary, `#!${process.execPath}\nawait import(${JSON.stringify(peer)});\n`, { mode: 0o700 });
  t.after(() => rmSync(area, { recursive: true, force: true }));
  return { area, binary };
}

function setup(t: TestContext, session?: string, instructions?: (area: string) => string) {
  const { area, binary } = provider(t);
  const h = spawnBridge(t, [entry, 'agy', '--command', binary, ...instructions ? ['--instructions', instructions(area)] : [],
    '-o', join(area, RUN_FILES.resultTemp),
    '--model', 'gemini-4-hydrogen', '--effort', 'low', ...session ? ['--conversation', session] : []], { cwd: area });
  const log = join(area, 'agy-calls.jsonl');
  return { ...h, area, calls: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [] };
}

/** The Run's failure explanation as the screen reads it, from the bridge's own output. */
function diagnose(h: ReturnType<typeof setup>, id: string, session: { provider: string; id: string } | null) {
  const folder = runFolder(h.area, id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, RUN_FILES.stdout), h.events().map(event => JSON.stringify(event)).join('\n') + '\n');
  return readRunFailure(h.area, { id, state: 'failed', reason: 'exit', resumes: null, session, launch: { adapter: 'agy' } });
}

test('Antigravity is given the folder of alpacawork\'s system instructions on every turn', async t => {
  let folder = '';
  const h = setup(t, undefined, area => {
    folder = join(area, 'instructions');
    mkdirSync(folder);
    writeFileSync(join(folder, 'AGENTS.md'), 'Synthetic system instructions.\n');
    return join(folder, 'AGENTS.md');
  });
  h.send('one', 'first');
  h.send('two', 'second');
  writeFileSync(join(h.area, 'release-turn'), '');
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  assert.deepEqual(h.calls().map(call => call.addDir), [folder, folder]);
});

test('Antigravity finishes a turn before taking the next instruction in the same conversation', async t => {
  const h = setup(t);
  h.send('one', 'first');
  await h.until(events => events.some(event => event.type === 'thread.started'));
  h.send('two', 'second\nline');
  await h.until(events => events.some(event => event.type === 'input.accepted' && event.id === 'two'));
  assert.equal(h.calls().length, 1);
  assert.equal(h.events().some(event => event.type === 'input.taken'), false);
  writeFileSync(join(h.area, 'release-turn'), '');
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  const events = h.events();
  assertInputOutcomes(events, { one: 'taken', two: 'taken' });
  assert.deepEqual(h.calls(), [false, true].map(resumed => ({
    text: resumed ? 'second\nline' : 'first', session: 'fixture-conversation', resumed,
    model: 'gemini-4-hydrogen', effort: 'low',
  })));
  assert.ok(events.findIndex(event => event.type === 'input.taken' && event.id === 'two') >
    events.findIndex(event => event.type === 'turn.completed'));
  writeFileSync(join(h.area, RUN_FILES.stdout), events.map(event => JSON.stringify(event)).join('\n') + '\n');
  const adapter = AGENT_RUNTIME_ADAPTERS.agy;
  const read = adapter.read({ mode: 'start', session: null, compaction: null }, h.area, { code: 0, signal: null });
  assert.deepEqual(read.outcome, { state: 'succeeded', session: 'fixture-conversation', result: 'answer second\nline' });
  assert.deepEqual(read.usage, { scope: 'conversation', counters: { input: 100, cacheRead: 25, cacheWrite: 0, output: 6 } });
  const readings = events.filter(event => event.type === 'context.updated').map(event => event.context);
  assert.deepEqual(readings, [34, 34].map(usedTokens => ({ usedTokens, compacted: false })));
  assert.equal(events.find(event => event.type === 'model.output').tokens, 4);
  const tally = new TallyParser('agy', 'agy', 'fixture-conversation');
  for (const event of events) tally.observe(event);
  assert.equal(tally.finish('complete').tools.command_execution, 1);
  const tool = events.flatMap(event => adapter.activity(event, '2026-12-01T10:00:01Z')).find(event => event.kind === 'tool_end');
  assert.match(tool?.outcome?.output?.text ?? '', /Command exited with code 1/);
  assert.equal(tool?.outcome?.failed, true);
});

test('Antigravity keeps a failed tool step and an unknown step state from stopping the turn', async t => {
  // An ERROR step is a tool that failed, and a state the adapter does not know is left unfinished: neither kills the CLI,
  // so the turn reaches the result it reports.
  for (const [prompt, failed] of [['failed-tool', true], ['unknown-step-state', false]] as const) {
    const h = setup(t);
    h.send('one', prompt);
    h.child.stdin.end();
    assert.equal(await h.exited, 0, `${prompt}: ${h.stderr()}`);
    const events = h.events();
    assert.equal(events.some(event => event.type === 'turn.failed'), false, prompt);
    assert.equal(events.some(event => event.type === 'turn.completed'), true, prompt);
    // A tool first seen in an unknown state is still a started call, so a failed turn cannot count its tools settled.
    assert.equal(events.filter(event => event.type === 'item.started' && event.item?.id === 'agy-1').length, 1, prompt);
    const completed = events.filter(event => event.type === 'item.completed' && event.item?.id === 'agy-1');
    if (failed) {
      assert.deepEqual(completed.map(event => [event.item.status, event.item.error]),
        [['failed', 'file does not exist']], prompt);
    } else assert.deepEqual(completed, [], prompt);
    assert.equal(readFileSync(join(h.area, RUN_FILES.resultTemp), 'utf8'), `answer ${prompt}`);
  }
});

test('Antigravity counts usage from a checkpoint during a prompt once', async t => {
  const h = setup(t);
  h.send('one', 'measure');
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  assert.deepEqual(h.events().filter(event => event.type === 'model.output').map(event => event.tokens), [4, 1]);
  assert.deepEqual(h.events().filter(event => event.type === 'context.updated').map(event => event.context),
    [{ usedTokens: 34, compacted: false }]);
});

test('Antigravity places held-back responses back to back, ending where the last was read, however the pipe splits them', async t => {
  // Counted at the read that brought them, held-back responses would read as made in that one moment.
  const h = setup(t);
  h.send('one', 'held');
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  const counts = h.events().filter(event => event.type === 'model.output');
  // Each count is sent when it is read; the earlier one, said again under its ID, moves before the later one.
  const latest = new Map(counts.map(event => [event.id, event]));
  const placed = [...latest.values()].map(({ tokens, span }) =>
    span ? [tokens, Date.parse(span.endedAt) - Date.parse(span.startedAt)] : [tokens]);
  assert.deepEqual(placed, [[30, 3000], [20, 2000], [5]]);
  const [first, second] = [...latest.values()];
  assert.equal(first.span.endedAt, second.span.startedAt);
  assert.deepEqual(counts.map(event => event.tokens), [30, 30, 20, 5]);
});

test('Antigravity checks for a checkpoint before reporting compaction success', async t => {
  for (const checkpoint of [true, false]) {
    const h = setup(t, 'fixture-conversation');
    if (!checkpoint) writeFileSync(join(h.area, 'missing-checkpoint'), '');
    h.child.stdin.end(JSON.stringify({ id: 'after', text: 'follow-up', compact: { instructions: null } }) + '\n');
    assert.equal(await h.exited, 0, h.stderr());
    const events = h.events();
    assert.equal(events.find(event => event.type.startsWith('compaction.'))?.type,
      checkpoint ? 'compaction.completed' : 'compaction.failed');
    assertInputOutcomes(events, { after: 'taken' });
    assert.deepEqual(h.calls().map(call => [call.session, call.text]), [
      ['fixture-conversation', null], ['fixture-conversation', 'follow-up'],
    ]);
  }
});

test('Antigravity tells the Run why compaction was cut off before its first instruction', async t => {
  const h = setup(t, 'fixture-conversation');
  writeFileSync(join(h.area, 'broken-compaction'), '');
  h.child.stdin.end(JSON.stringify({ id: 'after', text: 'follow-up', compact: { instructions: null } }) + '\n');
  assert.equal(await h.exited, 1);
  assert.equal(h.events().some(event => event.type === 'turn.started'), false);
  // The screen reads the Run's failure from its output, not from the bridge's stderr.
  const failure = diagnose(h, 'R-compaction', { provider: 'agy', id: 'fixture-conversation' });
  assert.match(failure?.message ?? '', /incomplete JSON line/);
});

test('Antigravity tells the Run why it was cut off before its conversation was known', async t => {
  const h = setup(t);
  h.send('one', 'broken-before-init');
  h.child.stdin.end();
  assert.equal(await h.exited, 1);
  assert.equal(h.events().some(event => event.type === 'thread.started'), false);
  const failure = diagnose(h, 'R-before-init', null);
  assert.match(failure?.message ?? '', /not valid JSON/);
  assert.doesNotMatch(failure?.message ?? '', /words/);
});

test('Antigravity keeps failed exits, foreign conversations and signed-out starts from succeeding', async t => {
  for (const prompt of ['foreign', 'auth', 'bad-exit']) {
    const h = setup(t, 'fixture-conversation');
    h.send('one', prompt);
    h.child.stdin.end();
    assert.equal(await h.exited, 1);
    assertInputOutcomes(h.events(), { one: prompt === 'bad-exit' ? 'taken' : 'uncertain' });
    assert.equal(h.events().some(event => event.type === 'turn.completed'), false);
    assert.equal(h.events().some(event => event.type === 'thread.started'), prompt === 'bad-exit');
    assert.equal(diagnose(h, `R-${prompt}`, null)?.signIn, prompt === 'auth' ? 'agy login' : undefined);
    assert.equal(existsSync(join(h.area, RUN_FILES.resultTemp)), false);
  }
});

test('Antigravity hands over a spent quota as a usage limit and any other failure, but not an unfinished tool or a finished turn', async t => {
  // bad-exit: the CLI reports SUCCESS with its reply, then exits with an error; broken-tail and bad-json-tail: then writes
  // half a line or a line that is not JSON. rejected-broken: a spent quota followed by half a line still holds the AI,
  // but what came after it is lost, so the request stays. broken-mid-tool: a tool's start lost after a broken line.
  for (const [prompt, cause, safe] of [['rejected', 'usage_limit', true], ['rejected-mid-tool', 'usage_limit', undefined],
    ['rejected-otherwise', undefined, true], ['bad-exit', undefined, undefined], ['broken-tail', undefined, undefined],
    ['bad-json-tail', undefined, undefined], ['rejected-broken', 'usage_limit', undefined],
    ['broken-mid-tool', undefined, undefined]] as const) {
    const h = setup(t);
    h.send('one', prompt);
    h.child.stdin.end();
    const exit = { code: await h.exited, signal: null };
    writeFileSync(join(h.area, RUN_FILES.stdout), h.events().map(event => JSON.stringify(event)).join('\n') + '\n');
    const observed = AGENT_RUNTIME_ADAPTERS.agy.read({ mode: 'start', session: null, compaction: null }, h.area, exit);
    const end = readEnd({ observed, outcome: observed.outcome, exit, measured: true });
    assert.deepEqual([end.availability, end.handoffSafe], [cause && { cause }, safe], prompt);
    if (prompt === 'rejected-broken') {
      // What the agent reported keeps its wording, and the failure also says why alpacawork stopped reading its output.
      const message = h.events().find(event => event.type === 'turn.failed')?.error?.message ?? '';
      assert.match(message, /Individual quota reached/);
      assert.match(message, /incomplete JSON line/);
    }
  }
});

test('Antigravity keeps why its output was cut off inside the stored failure message', async t => {
  // The agent's own failure is longer than the stored limit: the reason must not be cut away with its tail.
  const h = setup(t);
  h.send('one', 'long-broken');
  h.child.stdin.end();
  const exit = { code: await h.exited, signal: null };
  writeFileSync(join(h.area, RUN_FILES.stdout), h.events().map(event => JSON.stringify(event)).join('\n') + '\n');
  const observed = AGENT_RUNTIME_ADAPTERS.agy.read({ mode: 'start', session: null, compaction: null }, h.area, exit);
  const message = observed.failure?.message ?? '';
  assert.ok(message.length <= RUN_FAILURE_MESSAGE_LIMIT, `${message.length}`);
  assert.match(message, /incomplete JSON line/);
  assert.match(message, /Synthetic backend failure/);
});

test('Antigravity reads the quota of its Gemini models and the account its log names, without a turn', t => {
  const { area, binary } = provider(t);
  const read = () => spawnSync(process.execPath, [entry, 'agy', '--command', binary, '--limits'], {
    cwd: area, encoding: 'utf8', timeout: AGENT_CHECK_MS, env: { ...process.env, TMPDIR: area },
  });
  const result = read();
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { account: 'someone@example.com', windows: [
    { kind: 'weekly', usedPercent: 25, resetsAt: '2026-12-08T10:00:00.000Z', minutes: null, model: 'Gemini' },
    { kind: 'session', usedPercent: 62.5, resetsAt: '2026-12-05T09:00:00.000Z', minutes: null, model: 'Gemini' },
  ] });
  assert.deepEqual(readdirSync(area).filter(name => name.startsWith('alpacawork-agy-limits-')), []);
  // Another group's quota does not stand for the Gemini models.
  writeFileSync(join(area, 'without-gemini'), '');
  assert.equal(read().status, 2);
  rmSync(join(area, 'without-gemini'));
  // Signed out, the CLI asks for a sign-in and waits: the bridge answers then, so the other agents' limits are not held up.
  writeFileSync(join(area, 'signed-out'), '');
  const signedOut = read();
  assert.equal(signedOut.status, 2);
  assert.match(signedOut.stderr, /waits for a person/);
  rmSync(join(area, 'signed-out'));
  // A CLI that hangs is stopped in time for the bridge to answer, and remove the log naming the account, before the server stops it.
  writeFileSync(join(area, 'hang'), '');
  const hung = read();
  assert.equal(hung.signal, null);
  assert.equal(hung.status, 2);
  assert.deepEqual(readdirSync(area).filter(name => name.startsWith('alpacawork-agy-limits-')), []);
  assert.equal(existsSync(join(area, 'agy-calls.jsonl')), false);
});
