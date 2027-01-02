import { AGENT_RUNTIME_ADAPTERS } from '@alpacawork/backend/test-dist/agents/registry.js';
import { OutputActivityReader, readRunActivity } from '@alpacawork/backend/test-dist/runs/activity.js';
import { RUN_FILES } from '@alpacawork/contract/run';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { grokAvailability } from '../apps/agent-cli/test-dist/grok.js';
import { spawnBridge } from './helpers/bridge-process.ts';
import { assertInputOutcomes } from './fixtures/input-outcomes.ts';
import { readEnd } from '@alpacawork/backend/test-dist/runs/result-observation.js';

const entry = join(import.meta.dirname, '../apps/agent-cli/dist/cli.js');
function setup(t: TestContext, session?: string, options: string[] = [], env: NodeJS.ProcessEnv = {}) {
  const area = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-grok-test-')));
  const binary = join(area, 'grok');
  copyFileSync(join(import.meta.dirname, 'fixtures/fake-grok.mjs'), binary);
  chmodSync(binary, 0o755);
  const log = join(area, 'invocations'), release = join(area, 'release'), ready = join(area, 'ready');
  const bridge = spawnBridge(t, [entry, 'grok', ...options, '-o', join(area, 'result'), '--model', 'test-model',
    ...(session ? ['--session', session] : [])], {
    cwd: area, env: { ...process.env, PATH: `${area}${delimiter}${process.env.PATH}`,
      FAKE_GROK_LOG: log, FAKE_GROK_RELEASE: release, FAKE_GROK_READY: ready, ...env },
  });
  t.after(() => rmSync(area, { recursive: true, force: true }));
  return { ...bridge, area, ready, finish: () => writeFileSync(release, ''),
    invocations: (): any[] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(row => JSON.parse(row)) : [] };
}

test('Grok queues inputs, resumes exactly the same session, and removes private prompt files', async t => {
  const h = setup(t);
  h.send('one', 'hold');
  await h.until(() => h.invocations().length === 1);
  h.send('two', 'next');
  await h.until(rows => rows.some(row => row.type === 'input.accepted' && row.id === 'two'));
  assert.equal(h.events().some(row => row.type === 'input.taken'), false);
  assert.equal(h.invocations().length, 1);
  h.finish();
  await h.until(rows => rows.filter(row => row.type === 'turn.completed').length === 2);
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  assertInputOutcomes(h.events(), { one: 'taken', two: 'taken' });
  writeFileSync(join(h.area, RUN_FILES.stdout), h.events().map(event => JSON.stringify(event)).join('\n') + '\n');
  new OutputActivityReader(AGENT_RUNTIME_ADAPTERS.grok).poll(h.area);
  const step = readRunActivity(h.area)?.steps.at(-1);
  assert.equal(step?.tool, 'read_file');
  assert.equal(step.kind, 'file');
  assert.equal(step.text, 'catalog.txt');
  assert.equal(step.state, 'done');
  assert.deepEqual(step.result, { text: 'Catalog found', more: 1 });
  writeFileSync(join(h.area, RUN_FILES.resultTemp), readFileSync(join(h.area, 'result')));
  const read = AGENT_RUNTIME_ADAPTERS.grok.read({ mode: 'start', session: null }, h.area, { code: 0, signal: null });
  assert.equal(read.outcome.state, 'succeeded');
  assert.equal(read.session, h.events().find(event => event.type === 'thread.started').thread_id);
  assert.equal(read.usage, null); // These native fixtures supply no cache counts; never invent zeros.
  const [first, second] = h.invocations();
  assert.ok(first.args.includes('--session-id'));
  assert.ok(second.args.includes('--resume'));
  assert.equal(first.session, second.session);
  assert.equal(first.args.includes('hold'), false);
  assert.equal(first.args[first.args.indexOf('--model') + 1], 'test-model');
  assert.equal(h.events().filter(row => row.type === 'thread.started').length, 1);
  assert.equal(readFileSync(join(h.area, 'result'), 'utf8'), 'answer next');
  for (const call of h.invocations()) assert.equal(existsSync(call.promptFile), false);
});

test('Grok forwards reasoning effort with the model on new and resumed native turns', async t => {
  const h = setup(t, undefined, ['--effort', 'xhigh']);
  h.send('one', 'first');
  await h.until(rows => rows.some(row => row.type === 'turn.completed'));
  h.send('two', 'second'); h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  assert.equal(h.invocations().length, 2);
  for (const call of h.invocations()) {
    assert.equal(call.args[call.args.indexOf('--model') + 1], 'test-model');
    assert.equal(call.args[call.args.indexOf('--reasoning-effort') + 1], 'xhigh');
  }
  assert.ok(h.invocations()[1].args.includes('--resume'));
});

test('Grok gives alpacawork\'s system instructions as rules on every native turn', async t => {
  const file = join(realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-grok-rules-'))), 'AGENTS.md');
  t.after(() => rmSync(dirname(file), { recursive: true, force: true }));
  writeFileSync(file, 'Synthetic system instructions.\n');
  const h = setup(t, undefined, ['--instructions', file]);
  h.send('one', 'first');
  h.send('two', 'second');
  await h.until(rows => rows.filter(row => row.type === 'turn.completed').length === 2);
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  for (const call of h.invocations()) assert.equal(call.args[call.args.indexOf('--rules') + 1], 'Synthetic system instructions.\n');
});

test('Grok resumes a supplied conversation without starting a replacement', async t => {
  const session = '12345678-1234-1234-1234-123456789abc';
  const h = setup(t, session);
  h.send('one', 'hello'); h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  assert.ok(h.invocations()[0].args.includes('--resume'));
  assert.equal(h.events().find(row => row.type === 'thread.started').thread_id, session);
});

test('Grok live output counts each response once without recounting the terminal total', async t => {
  const h = setup(t);
  h.send('one', 'measured');
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  assert.deepEqual(h.events().filter(event => event.type === 'model.output').map(event => event.tokens), [4, 4, 0, 5]);
  assert.deepEqual(h.events().filter(event => event.type === 'usage.observed').at(-1)!.observation.counters,
    { input: 1, cacheRead: 0, cacheWrite: 0, output: 5 });
});

test('Grok spreads counts from side-by-side subagents over their open spawns', async t => {
  const h = setup(t);
  h.send('one', 'parallel-spawn');
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  const outputs = h.events().filter(event => event.type === 'model.output');
  assert.deepEqual(outputs.map(event => event.tokens), [300, 200, 150, 100, 50]);
  const [alone, beside, lastLeft, aloneAgain, after] = outputs;
  // Two spawns open, then the first count after one left: that call may have started before the count read last.
  for (const event of [beside, lastLeft]) {
    assert.ok(event.span, 'a reply from side-by-side spawns carries its interval');
    assert.ok(Date.parse(event.span.startedAt) < Date.parse(event.span.endedAt));
  }
  assert.ok(Date.parse(lastLeft.span.startedAt) > Date.parse(beside.span.startedAt), 'it starts at the spawn still open');
  // A spawn running alone reports its calls in turn, and nothing is open at the end: placed as any other count.
  for (const event of [alone, aloneAgain, after]) assert.equal(event.span, undefined);
});

test('Grok records a successful automatic compaction with the readings around it', async t => {
  const h = setup(t);
  h.send('one', 'auto-compact'); h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  writeFileSync(join(h.area, RUN_FILES.stdout), h.events().map(event => JSON.stringify(event)).join('\n') + '\n');
  const compactions: unknown[] = [];
  new OutputActivityReader(AGENT_RUNTIME_ADAPTERS.grok, undefined, undefined, fill => compactions.push(fill)).poll(h.area);
  assert.deepEqual(compactions, [{ beforeTokens: 30_000, afterTokens: 7_000, automatic: true }]);
});

for (const prompt of ['auth', 'malformed', 'disconnect', 'no-end', 'truncated', 'wrong-session', 'false-success', 'refused', 'after-end']) {
  test(`Grok fails on ${prompt}, keeping only what it had said`, async t => {
    const h = setup(t); h.send('one', prompt); h.child.stdin.end();
    assert.equal(await h.exited, 1, h.stderr());
    assert.equal(h.events().some(row => row.type === 'turn.completed'), false);
    const said = existsSync(join(h.area, 'result')) ? readFileSync(join(h.area, 'result'), 'utf8') : null;
    assert.equal(said, ['auth', 'malformed', 'after-end'].includes(prompt) ? null : `answer ${prompt}`);
    assertInputOutcomes(h.events(), { one: ['auth', 'malformed'].includes(prompt) ? 'uncertain' : 'taken' });
    for (const call of h.invocations()) assert.equal(existsSync(call.promptFile), false);
    if (prompt === 'auth') {
      const { cause, signIn } = h.events().find(row => row.type === 'turn.failed')!.error as Record<string, unknown>;
      assert.deepEqual([cause, signIn], ['signed_out', 'grok login']);
    }
  });
}

for (const prompt of ['preempt', 'interrupt']) test(`Grok interruption during ${prompt} settles inputs and cleans prompts`, async t => {
  const h = setup(t); h.send('one', prompt);
  await h.until(() => prompt === 'preempt' ? h.invocations().length === 1 : existsSync(h.ready));
  h.send('two', 'queued');
  await h.until(rows => rows.some(row => row.type === 'input.accepted' && row.id === 'two'));
  h.child.kill('SIGTERM');
  assert.equal(await h.exited, 143);
  assertInputOutcomes(h.events(), { one: prompt === 'preempt' ? 'uncertain' : 'taken', two: 'uncertain' });
  assert.equal(h.invocations().length, 1);
  for (const call of h.invocations()) assert.equal(existsSync(call.promptFile), false);
});

for (const outcome of ['ok', 'fail']) test(`Grok ${outcome === 'ok' ? 'compacts in a process of its own before' : 'tells a failed compaction and still runs'} the first instruction`, async t => {
  const session = '12345678-1234-1234-1234-123456789abc';
  const h = setup(t, session, [], { FAKE_GROK_COMPACT: outcome });
  h.child.stdin.write(`${JSON.stringify({ id: 'one', text: 'hello', compact: { instructions: 'ignored by Grok' } })}\n`);
  await h.until(rows => rows.some(row => row.type === 'turn.completed'));
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  assert.deepEqual(h.invocations().map(call => [call.prompt, call.session, call.args.includes('--resume')]), [['/compact', session, true], ['hello', session, true]]);
  const types = h.events().map(row => row.type).filter(type => type.startsWith('compaction.') || type.startsWith('turn.') || type === 'error');
  assert.deepEqual(types, [outcome === 'ok' ? 'compaction.completed' : 'compaction.failed', 'turn.started', 'turn.completed']);
  if (outcome === 'fail') assert.match(h.events().find(row => row.type === 'compaction.failed').message, /synthetic compaction failure/);
  // History keeps each compaction once: the bridge says it compacted once, and nothing when it did not.
  assert.equal(h.events().filter(event => event.type === 'context.updated' && event.context?.compacted === true).length, outcome === 'ok' ? 1 : 0);
  assert.deepEqual(h.events().filter(event => event.type === 'usage.observed' && event.observation.scope === 'outside')
    .map(event => [event.observation.counters.output, event.observation.reason]), outcome === 'ok' ? [[1, 'outside_turn']] : []);
  assertInputOutcomes(h.events(), { one: 'taken' });
  assert.equal(readFileSync(join(h.area, 'result'), 'utf8'), 'answer hello');
});

test('Grok output that breaks after its finished turn does not send the request to another AI', async t => {
  const h = setup(t);
  h.send('one', 'after-end');
  h.child.stdin.end();
  const exit = { code: await h.exited, signal: null };
  assert.notEqual(exit.code, 0);
  writeFileSync(join(h.area, RUN_FILES.stdout), h.events().map(event => JSON.stringify(event)).join('\n') + '\n');
  const observed = AGENT_RUNTIME_ADAPTERS.grok.read({ mode: 'start', session: null, compaction: null }, h.area, exit);
  const end = readEnd({ observed, outcome: observed.outcome, exit, measured: true });
  assert.equal(end.outcome.state, 'failed');
  assert.equal(end.handoffSafe, undefined);
});

test('Grok tool completion without an ID still reaches handoff safety as used and unsettled', async t => {
  const h = setup(t);
  h.send('one', 'nameless-tool-end');
  h.child.stdin.end();
  const exit = { code: await h.exited, signal: null };
  assert.notEqual(exit.code, 0);
  writeFileSync(join(h.area, RUN_FILES.stdout), h.events().map(event => JSON.stringify(event)).join('\n') + '\n');
  new OutputActivityReader(AGENT_RUNTIME_ADAPTERS.grok).poll(h.area);
  const observed = AGENT_RUNTIME_ADAPTERS.grok.read({ mode: 'start', session: null, compaction: null }, h.area, exit);
  assert.equal(observed.toolsUsed, true);
  assert.equal(observed.toolsSettled, false);
  for (const processCleanup of ['contained', 'uncontained'] as const) {
    const end = readEnd({ observed, outcome: observed.outcome, exit, measured: true, processCleanup });
    assert.equal(end.outcome.state, 'failed');
    assert.equal(end.handoffSafe, undefined, processCleanup);
  }
});

test('Grok leaves its own subagents off when told to', async t => {
  const h = setup(t, undefined, ['--no-subagents']);
  h.send('one', 'first'); h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  assert.ok(h.invocations()[0].args.includes('--no-subagents'));
});

test('Grok names the cause of a failure only when its words leave no doubt', () => {
  for (const [message, cause] of [
    ['Not signed in. Run grok login or set XAI_API_KEY.', 'signed_out'],
    ['API error (status 402 Payment Required): synthetic', 'usage_limit'],
    ['You have run out of credits or need a Grok subscription.', 'usage_limit'],
    ["You've reached your free Grok Build usage limit for now.", 'usage_limit'],
    ['The model is temporarily overloaded. Please try again.', 'model_capacity'],
    ["You've hit the rate limit for your plan.", undefined],
    ['Synthetic failure in file 402', undefined],
  ] as const) assert.equal(grokAvailability(message).availability?.cause, cause, message);
  assert.deepEqual(grokAvailability(null), {});
});
