import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AGENT_RUNTIME_ADAPTERS } from '@alpacawork/backend/test-dist/agents/registry.js';
import { compileAgentSetting, prepareAgentLaunch, resolveAgentLaunchArgv } from '@alpacawork/contract';
import { defaultAgentSetting } from './helpers/agent-settings.ts';
import { RUN_FILES, runOutputSpeed } from '@alpacawork/contract/run';
import { OutputActivityReader, readRunActivity } from '@alpacawork/backend/test-dist/runs/activity.js';
import { readEnd } from '@alpacawork/backend/test-dist/runs/result-observation.js';
import { openCodeAvailability } from '../apps/agent-cli/test-dist/opencode.js';
import { assertInputOutcomes } from './fixtures/input-outcomes.ts';
import { spawnBridge } from './helpers/bridge-process.ts';

const entry = join(import.meta.dirname, '../apps/agent-cli/dist/cli.js');
const peer = new URL('./fixtures/fake-opencode.mjs', import.meta.url).href;
const sessionId = 'ses_alpacawork_fixture';
/** The configuration of a launch with the default options. */
const noSubagents = { permissions: [{ action: 'subagent', resource: '*', effect: 'deny' }] };

function launch(t: TestContext, session?: string, options: string[] = [], config?: string) {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-opencode-'));
  const binary = join(root, 'opencode');
  const result = join(root, RUN_FILES.resultTemp);
  const log = join(root, 'opencode-prompts.jsonl');
  writeFileSync(binary, `#!${process.execPath}\nawait import(${JSON.stringify(peer)});\n`, { mode: 0o700 });
  const settings = compileAgentSetting('opencode', {
    ...defaultAgentSetting('opencode'), params: { model: ['local/model#review'] },
  }, undefined);
  const planned = prepareAgentLaunch(settings, session ? { mode: 'resume', path: process.env.PATH!,
    previous: { adapter: 'opencode', values: { model: 'local/model#review' } } }
    : { mode: 'start', path: process.env.PATH! });
  const [, kind, ...args] = resolveAgentLaunchArgv(planned.launch, { result, ...(session ? { session } : {}) });
  const bridge = spawnBridge(t, [entry, kind!, '--command', binary, ...args, ...options], { cwd: root,
    ...config === undefined ? {} : { env: { ...process.env, OPENCODE_CONFIG_CONTENT: config } } });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { ...bridge, root, result, log };
}

test('OpenCode gets what alpacawork sets for a launch beside the configuration it already has', { timeout: 15_000 }, async t => {
  // OpenCode reads its inline configuration as JSONC.
  const h = launch(t, undefined, ['--instructions', '/run/instructions/AGENTS.md', '--compaction-buffer', '20000'], `{ // the user's own
    "instructions": ["CONTRIBUTING.md"], "compaction": { "auto": true, "buffer": 5 },
    "permissions": [{ "action": "subagent", "resource": "*", "effect": "allow" }],\n}`);
  h.send('first', 'first');
  await h.until(rows => rows.some(row => row.type === 'turn.completed'));
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  // The last rule that matches decides, so the one that turns subagents off comes after the user's.
  assert.deepEqual(JSON.parse(readFileSync(h.log, 'utf8')).config, {
    instructions: ['CONTRIBUTING.md', '/run/instructions/AGENTS.md'], compaction: { auto: true, buffer: 20_000 },
    permissions: [{ action: 'subagent', resource: '*', effect: 'allow' }, { action: 'subagent', resource: '*', effect: 'deny' }] });
});

test('OpenCode hands a request over after a spent allowance, and keeps what it had said', { timeout: 30_000 }, async t => {
  // As with every AI, one that has already said something keeps the request.
  for (const [prompt, said, tools, handoff] of [['spent-first', null, 0, true], ['spent-later', null, 1, true],
    ['spent-after-words', 'Half done', 1, undefined]] as const) {
    const h = launch(t);
    h.send('one', prompt);
    h.child.stdin.end();
    assert.equal(await h.exited, 1, h.stderr());
    assertInputOutcomes(h.events(), { one: 'taken' });
    assert.equal(existsSync(h.result) ? readFileSync(h.result, 'utf8') : null, said);
    writeFileSync(join(h.root, RUN_FILES.stdout), h.events().map(event => JSON.stringify(event)).join('\n') + '\n');
    const exit = { code: 1, signal: null };
    const observed = AGENT_RUNTIME_ADAPTERS.opencode.read({ mode: 'start', session: null }, h.root, exit);
    assert.equal(observed.session, sessionId, prompt);
    const end = readEnd({ observed, outcome: observed.outcome, exit, measured: true });
    assert.deepEqual([end.availability?.cause, end.handoffSafe], ['weekly_limit', handoff], prompt);
    assert.equal(h.events().filter(event => event.type === 'tool.completed').length, tools);
  }
});

test('OpenCode leaves a failure whose tools are unknown with the AI it happened in', { timeout: 15_000 }, async t => {
  const h = launch(t, sessionId);
  h.send('one', 'failed');
  h.child.stdin.end();
  assert.equal(await h.exited, 1, h.stderr());
  writeFileSync(join(h.root, RUN_FILES.stdout), h.events().map(event => JSON.stringify(event)).join('\n') + '\n');
  const exit = { code: 1, signal: null };
  const observed = AGENT_RUNTIME_ADAPTERS.opencode.read({ mode: 'resume', session: sessionId }, h.root, exit);
  const end = readEnd({ observed, outcome: observed.outcome, exit, measured: true });
  assert.deepEqual([end.availability, end.handoffSafe], [undefined, undefined]);
});

test('OpenCode names the cause of a failure by the type OpenCode gives it', () => {
  const go = (message: string, body?: string) => ({ type: 'provider.go-limit', message, ...body ? { response: { status: 429, body } } : {} });
  for (const [error, cause] of [
    [go('Synthetic', '{"limitName":"5 hour"}'), 'session_limit'],
    [go('Weekly usage limit reached.'), 'weekly_limit'],
    [{ type: 'provider.model-budget-limit', message: 'Synthetic' }, 'model_limit'],
    [{ type: 'provider.quota', message: 'Synthetic' }, 'usage_limit'],
    [{ type: 'provider.auth', message: 'Synthetic' }, 'signed_out'],
    [{ type: 'provider.rate-limit', message: 'Synthetic' }, undefined],
    [{ type: 'provider', message: 'Weekly usage limit reached.' }, undefined],
  ] as const) assert.equal(openCodeAvailability(error)?.cause, cause, JSON.stringify(error));
});

test('OpenCode takes queued instructions in order and records the final answer and tool result', { timeout: 15_000 }, async t => {
  const h = launch(t);
  const followup = 'second\n日本語\u2028続き';
  h.send('first', 'first');
  h.send('next', followup);
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  const events = h.events();
  assertInputOutcomes(events, { first: 'taken', next: 'taken' });
  assert.ok(events.findIndex(event => event.type === 'input.taken' && event.id === 'next') >
    events.findIndex(event => event.type === 'turn.completed'));
  assert.deepEqual(readFileSync(h.log, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line)), ['first', followup]
    .map((text, index) => ({ text, resumed: index > 0, config: noSubagents })));
  assert.deepEqual(events.filter(event => event.type === 'thread.started').map(event => event.thread_id), [sessionId]);
  writeFileSync(join(h.root, RUN_FILES.stdout), events.map(event => JSON.stringify(event)).join('\n') + '\n');
  const adapter = AGENT_RUNTIME_ADAPTERS.opencode;
  const outcome = adapter.read({ mode: 'start', session: null, compaction: null }, h.root, { code: 0, signal: null });
  assert.deepEqual(outcome.outcome, { state: 'succeeded', session: sessionId, result: `reply ${followup}` });
  assert.deepEqual(outcome.usage, { scope: 'run', counters: { input: 30, cacheRead: 27, cacheWrite: 0, output: 21 } });
  const observed = adapter.read({ mode: 'start', session: null }, h.root, { code: 0, signal: null }, true).usageEvidence;
  assert.deepEqual(observed?.observations.map(row => [row.id, row.counters.input, row.counters.output]), [['progress', 10, 7], ['answer', 10, 7]]);
  const activity = events.flatMap(event => adapter.activity(event, '2026-01-01T00:00:00Z'));
  assert.equal(activity.find(event => event.kind === 'tool_end')?.outcome?.failed, true);
  assert.match(activity.find(event => event.kind === 'tool_end')?.outcome?.output?.text ?? '', /Review the tool permission in OpenCode/);
});

test('OpenCode keeps the times of steps printed together at the end, so their counts are not squeezed', { timeout: 15_000 }, async t => {
  const h = launch(t);
  h.send('one', 'batched');
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  writeFileSync(join(h.root, RUN_FILES.stdout), h.events().map(event => JSON.stringify(event)).join('\n') + '\n');
  new OutputActivityReader(AGENT_RUNTIME_ADAPTERS.opencode).poll(h.root);
  const speed = runOutputSpeed([readRunActivity(h.root)?.output], Math.floor(Date.now() / 1000) + 1);
  assert.equal(speed?.rate, 91);
  const rows = h.events().filter(event => event.type === 'model.output');
  assert.deepEqual(rows.map(row => row.tokens), [1000, 1000]);
  // Each count covers its own ten seconds, not the single read that printed both at the end.
  assert.equal(rows[0]!.span.endedAt, rows[1]!.span.startedAt);
});

test('OpenCode saves the response after background work ends', { timeout: 15_000 }, async t => {
  const h = launch(t, sessionId);
  h.send('one', 'first');
  h.child.stdin.end();
  assert.equal(await h.exited, 0, h.stderr());
  assert.equal(readFileSync(h.result, 'utf8'), 'reply first');
  assertInputOutcomes(h.events(), { one: 'taken' });
  assert.deepEqual(JSON.parse(readFileSync(h.log, 'utf8')), { text: 'first', resumed: true, config: noSubagents });
});

test('OpenCode stops before transfer for a missing session and records failures after transfer', { timeout: 15_000 }, async t => {
  for (const [session, prompt] of [['ses_missing', 'never send'], [sessionId, 'failed'], [sessionId, 'disconnect']] as const) {
    const h = launch(t, session);
    h.send('one', prompt);
    h.child.stdin.end();
    assert.equal(await h.exited, 1);
    assertInputOutcomes(h.events(), { one: session === sessionId ? 'uncertain' : 'not_sent' });
    assert.equal(existsSync(h.log), session === sessionId);
    assert.equal(existsSync(h.result), false);
    assert.equal(h.events().some(event => event.type === 'turn.completed'), false);
  }
});

test('OpenCode reports the Go allowance of the signed-in workspace, and no figures for any other answer', { timeout: 30_000 }, t => {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-opencode-limits-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const binary = join(root, 'opencode'), answer = join(root, 'usage.json');
  writeFileSync(binary, `#!${process.execPath}\nawait import(${JSON.stringify(peer)});\n`, { mode: 0o700 });
  const read = (data?: unknown) => {
    if (data === undefined) rmSync(answer, { force: true });
    else writeFileSync(answer, JSON.stringify({ location: { directory: root }, data }));
    return spawnSync(process.execPath, [entry, 'opencode', '--command', binary, '--limits'], { cwd: root, encoding: 'utf8', timeout: 10_000 });
  };
  const workspace = { id: 'wrk_fixture', name: 'Synthetic workspace', usageURL: 'https://example.invalid/usage' };
  const meter = (percent: number, limited = false) => ({ percent, limited, resetsAt: Date.parse('2026-12-08T10:00:00Z') });
  const go = { rolling: meter(0), weekly: meter(42.5), monthly: meter(99, true) };
  const known = read({ workspace, go, budgets: [] });
  assert.equal(known.status, 0, known.stderr);
  const window = (kind: string, usedPercent: number) => ({ kind, minutes: null, model: null, usedPercent, resetsAt: '2026-12-08T10:00:00.000Z' });
  assert.deepEqual(JSON.parse(known.stdout), { account: null, windows: [window('session', 0), window('weekly', 42.5), window('monthly', 100)] });
  // Signed out, without Go, a damaged meter, and a CLI without the endpoint.
  for (const data of [null, { workspace, budgets: [] }, { workspace, go: { ...go, weekly: meter(-1) }, budgets: [] }, undefined]) {
    const unknown = read(data);
    assert.equal(unknown.status, 2);
    assert.equal(unknown.stdout, '');
    assert.doesNotMatch(unknown.stderr, /wrk_fixture|Synthetic workspace/);
  }
});
