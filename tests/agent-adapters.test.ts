import { modelListFor } from '@alpacawork/contract';
/** Synthetic streams through the real adapter and input owners. No real CLI. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { AGENT_RUNTIME_ADAPTERS as adapters } from '@alpacawork/backend/test-dist/agents/registry.js';
import { AgentInputChannel } from '@alpacawork/backend/test-dist/runs/input.js';
import { readEnd } from '@alpacawork/backend/test-dist/runs/result-observation.js';
import { agentEnvironment } from '@alpacawork/backend/test-dist/runs/env.js';
import { MAX_LINE } from '@alpacawork/backend/test-dist/runs/readers/jsonl.js';
import { RUN_FILES, RUN_RESULT_LIMIT, RUN_TOOL_ID_LIMIT } from '@alpacawork/contract/run';
import { compileAgentSetting, prepareAgentLaunch } from '@alpacawork/contract';
import { defaultAgentSetting } from './helpers/agent-settings.ts';
import { BUILTIN_ADAPTER_IDS } from '@alpacawork/contract/agent-adapters';
import { claudeLimit } from '@alpacawork/backend/test-dist/agents/adapters/claude.js';
import { copilotFailure } from '../apps/agent-cli/test-dist/copilot.js';
import { codexFailure, codexUsage } from '../apps/agent-cli/test-dist/codex.js';
import { emitToolEnd, emitToolStart } from '../apps/agent-cli/test-dist/tool-activity.js';
import { tokenUsage } from '../apps/agent-cli/test-dist/usage.js';
import { recordedRun } from '@alpacawork/backend/test-dist/runs/run-view.js';
import { inertFixtureLaunch } from './helpers/agent-stub.ts';
import { record } from './runs-fixtures.ts';

const start = { mode: 'start', session: null } as const;
const resume = { mode: 'resume', session: 'session' } as const;
const exit = { code: 0, signal: null };
const counters = { input: 10, cacheRead: 4, cacheWrite: 1, output: 2 };

test('Run views expose each adapter’s model and effort while keeping its frozen launch choices', () => {
  const examples = [
    ['opencode', 'open-code-go', { model: 'opencode-go/deepseek-v4.1-flash#high' }, 'opencode-go/deepseek-v4.1-flash', 'high'],
    ['opencode', 'open-code-go', { model: 'opencode-go/deepseek-v4.1-flash' }, 'opencode-go/deepseek-v4.1-flash', null],
    ['claude', 'claude-chrome', { model: 'sonnet', effort: 'high' }, 'sonnet', 'high'],
    ['codex', 'codex', { model: 'gpt-6.2-sol', effort: 'xhigh' }, 'gpt-6.2-sol', 'xhigh'],
    ['pi', 'pi', { model: 'provider/model', effort: 'off' }, 'provider/model', 'off'],
  ] as const;
  for (const [adapter, agent, values, modelId, effort] of examples) {
    const view = recordedRun(record('R1', { agent, launch: inertFixtureLaunch(adapter, values) }));
    assert.deepEqual({ agent: view.agent, modelId: view.modelId, effort: view.effort, launchValues: view.launchValues },
      { agent, modelId, effort, launchValues: values });
  }
});

function fixture(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'adapter-unit-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const stream = (...rows: unknown[]) => writeFileSync(join(folder, RUN_FILES.stdout), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const append = (...rows: unknown[]) => appendFileSync(join(folder, RUN_FILES.stdout), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  return { folder, stream, append, reply: (text: string | Buffer) => writeFileSync(join(folder, RUN_FILES.resultTemp), text) };
}

test('native assigned sessions, reply, usage and tool activity use only root structured events', t => {
  const f = fixture(t), native = adapters.claude;
  f.stream({ type: 'command_lifecycle', state: 'started', command_uuid: 'input' },
    { type: 'result', session_id: 'child', is_error: false, result: 'wrong' },
    { type: 'assistant', session_id: 'session', message: { content: [{ type: 'text', text: 'Selected model is at capacity. Please try a different model.' }] } },
    { type: 'result', session_id: 'session', is_error: false, result: 'synthetic reply', modelUsage: {
      first: { inputTokens: 7, cacheReadInputTokens: 3, cacheCreationInputTokens: 1, outputTokens: 1 },
      second: { inputTokens: 3, cacheReadInputTokens: 1, cacheCreationInputTokens: 0, outputTokens: 1 },
    } });
  const read = native.read(resume, f.folder, exit);
  assert.deepEqual(read.outcome, { state: 'succeeded', session: 'session', result: 'synthetic reply' });
  assert.deepEqual(read.usage, { scope: 'conversation', counters });
  assert.equal(read.failure, undefined);
  const stdin = new PassThrough(), channel = new AgentInputChannel<string>(stdin, native.input);
  let sent = ''; stdin.on('data', chunk => { sent += chunk; });
  assert.equal(channel.write('run', 'literal {session}\nquoted "words"', 'input'), true);
  assert.deepEqual(JSON.parse(sent), { type: 'user', uuid: 'input', parent_tool_use_id: null,
    message: { role: 'user', content: 'literal {session}\nquoted "words"' } });
  assert.deepEqual(channel.poll(f.folder, 'session').taken, ['run']);
  assert.equal(channel.open, false);
  assert.deepEqual(native.activity({ type: 'assistant', parent_tool_use_id: null, message: { content: [
    { type: 'tool_use', name: 'Bash', id: 'tool', input: { command: 'git status' } }] } }, '2026-01-01T00:00:00Z')
    .map(event => [event.kind, event.id, event.toolName]), [['tool_start', 'tool', 'Bash']]);
  f.append({ type: 'command_lifecycle', state: 'started', command_uuid: 'next' });
  const unfinished = native.read(resume, f.folder, exit);
  assert.equal(unfinished.outcome.state, 'failed');
  assert.equal(unfinished.usage, null);
});

test('all bridge IDs consume the common boundary after admission, keep continuation identity and require a completed turn', t => {
  const f = fixture(t);
  f.stream({ type: 'turn.started' }, { type: 'input.accepted', id: 'one' }, { type: 'thread.started', thread_id: 'session' },
    { type: 'input.taken', id: 'one' }, { type: 'turn.completed', usage: { scope: 'run', counters } });
  f.reply('bridge reply');
  for (const id of BUILTIN_ADAPTER_IDS.filter(id => id !== 'claude')) {
    assert.equal(adapters[id].earlySession(start, f.folder), 'session', id);
    for (const invocation of [start, resume]) {
      const read = adapters[id].read(invocation, f.folder, exit);
      assert.deepEqual(read.outcome, { state: 'succeeded', session: 'session', result: 'bridge reply' }, id);
      assert.deepEqual(read.usage, { scope: 'run', counters }, id);
    }
    const mismatch = adapters[id].read({ ...resume, session: 'other' }, f.folder, exit);
    assert.equal(mismatch.outcome.state, 'failed', id);
    assert.equal(mismatch.session, null, id); assert.equal(mismatch.usage, null, id);
    assert.equal(adapters[id].earlySession({ ...resume, session: 'other' }, f.folder), null, id);
  }
  f.append({ type: 'turn.started' });
  assert.equal(adapters.codex.read(resume, f.folder, exit).outcome.state, 'failed');
  f.append({ type: 'thread.started', thread_id: 'other' }, { type: 'turn.completed', usage: null });
  assert.equal(adapters.codex.read(resume, f.folder, exit).outcome.state, 'failed');
});

test('Codex overload cannot hand off an unfinished tool', t => {
  const f = fixture(t), failed = { code: 1, signal: null };
  for (const type of ['dynamic_tool_call', 'collab_agent_tool_call']) {
    const item = { type, id: 'tool' };
    for (const finished of [false, true]) {
      f.stream({ type: 'thread.started', thread_id: 'session' },
        { type: 'item.started', item: { type: 'agent_message', id: 'message' } },
        { type: 'item.started', item },
        ...finished ? [{ type: 'item.completed', item }] : [],
        { type: 'turn.failed', error: { cause: 'model_capacity' } });
      const observed = adapters.codex.read(resume, f.folder, failed);
      assert.equal(observed.toolsUsed, true, type);
      const end = readEnd({ observed, outcome: observed.outcome, exit: failed, measured: true });
      assert.equal(end.availability?.cause, 'model_capacity');
      assert.equal(end.handoffSafe, finished ? true : undefined, type);
    }
  }
});

test('tool completion events without a non-empty ID mark tools as used and unsettled across adapters', t => {
  const f = fixture(t), failed = { code: 1, signal: null };
  const cases = [
    {
      name: 'claude missing tool_use_id',
      adapter: adapters.claude,
      rows: [
        { type: 'system', subtype: 'init', session_id: 'session' },
        { type: 'user', session_id: 'session', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
        { type: 'assistant', session_id: 'session', is_api_error_message: true, api_error: 'usage_limit_reached',
          api_error_params: { rate_limit_info: { rateLimitType: 'seven_day' } }, message: { content: [] } },
        { type: 'result', session_id: 'session', is_error: true, result: 'Weekly limit reached' },
      ],
    },
    {
      name: 'claude empty tool_use_id',
      adapter: adapters.claude,
      rows: [
        { type: 'system', subtype: 'init', session_id: 'session' },
        { type: 'user', session_id: 'session', message: { content: [{ type: 'tool_result', tool_use_id: '', content: 'ok' }] } },
        { type: 'assistant', session_id: 'session', is_api_error_message: true, api_error: 'usage_limit_reached',
          api_error_params: { rate_limit_info: { rateLimitType: 'seven_day' } }, message: { content: [] } },
        { type: 'result', session_id: 'session', is_error: true, result: 'Weekly limit reached' },
      ],
    },
    {
      name: 'codex missing item id',
      adapter: adapters.codex,
      rows: [
        { type: 'thread.started', thread_id: 'session' },
        { type: 'item.completed', item: { type: 'command_execution', aggregatedOutput: 'ok', exitCode: 0 } },
        { type: 'turn.failed', error: { cause: 'weekly_limit', message: 'Weekly limit reached' } },
      ],
    },
    {
      name: 'codex empty item id',
      adapter: adapters.codex,
      rows: [
        { type: 'thread.started', thread_id: 'session' },
        { type: 'item.completed', item: { id: '', type: 'command_execution', aggregatedOutput: 'ok', exitCode: 0 } },
        { type: 'turn.failed', error: { cause: 'weekly_limit', message: 'Weekly limit reached' } },
      ],
    },
    {
      name: 'grok missing tool id',
      adapter: adapters.grok,
      rows: [
        { type: 'thread.started', thread_id: 'session' },
        { type: 'tool.completed', tool: 'command_execution', name: 'bash', result: 'ok', failed: false },
        { type: 'turn.failed', error: { cause: 'weekly_limit', message: 'Weekly limit reached' } },
      ],
    },
  ];
  for (const { name, adapter, rows } of cases) {
    f.stream(...rows);
    const observed = adapter.read(resume, f.folder, failed);
    assert.equal(observed.toolsUsed, true, name);
    assert.equal(observed.toolsSettled, false, name);
    for (const processCleanup of ['contained', 'uncontained'] as const) {
      const end = readEnd({ observed, outcome: observed.outcome, exit: failed, measured: true, processCleanup });
      assert.equal(end.availability?.cause, 'weekly_limit', `${name} (${processCleanup})`);
      assert.equal(end.handoffSafe, undefined, `${name} (${processCleanup})`);
    }
  }
  for (const [label, emitInvalid] of [
    ['missing start id', (emit: (event: unknown) => void) => emitToolStart({ emit }, 'mcp_tool_call', undefined, 'bash', {})],
    ['empty end id', (emit: (event: unknown) => void) => emitToolEnd({ emit }, 'mcp_tool_call', '', 'bash', 'ok', false)],
    ['oversized end id', (emit: (event: unknown) => void) => emitToolEnd({ emit }, 'mcp_tool_call', 'x'.repeat(RUN_TOOL_ID_LIMIT + 1), 'bash', 'ok', false)],
  ] as const) {
    const emitted: unknown[] = [];
    emitInvalid((...events: unknown[]) => emitted.push(...events));
    assert.equal(emitted.length, 1, label);
    for (const id of ['grok', 'pi', 'copilot'] as const) {
      f.stream({ type: 'thread.started', thread_id: 'session' }, ...emitted,
        { type: 'turn.failed', error: { cause: 'weekly_limit', message: 'Weekly limit reached' } });
      const observed = adapters[id].read(resume, f.folder, failed);
      assert.equal(observed.toolsUsed, true, `${id} ${label}`);
      assert.equal(observed.toolsSettled, false, `${id} ${label}`);
      assert.equal(adapters[id].activity(emitted[0], '2026-01-01T00:00:00Z').length, 0, `${id} display ignores ${label}`);
      for (const processCleanup of ['contained', 'uncontained'] as const) {
        const end = readEnd({ observed, outcome: observed.outcome, exit: failed, measured: true, processCleanup });
        assert.equal(end.availability?.cause, 'weekly_limit', `${id} ${label} (${processCleanup})`);
        assert.equal(end.handoffSafe, undefined, `${id} ${label} (${processCleanup})`);
      }
    }
  }
});

test('any error the AI ends with goes to the next AI, unless a tool was cut off or alpacawork ended the Run', () => {
  const failed = { code: 1, signal: null }, error = { message: 'Something broke' };
  const observed = (fields: object) => ({ session: 'session', usage: null, compaction: null, toolsSettled: true, turnCompleted: false,
    outcome: { state: 'failed' as const, reason: 'exit' as const }, ...fields });
  const cases = [
    { name: 'an error without a known cause', observed: observed({ failure: error }), handoff: true },
    { name: 'an exit code without an error message', observed: observed({}), handoff: true },
    { name: 'a known limit', observed: observed({ failure: { ...error, cause: 'session_limit' } }), handoff: true, cause: 'session_limit' },
    { name: 'a tool cut off', observed: observed({ failure: error, toolsSettled: false }), handoff: false },
    { name: 'a crash by a signal', observed: observed({}), exit: { code: null, signal: 'SIGSEGV' }, handoff: true },
    { name: 'a signal alpacawork sent', observed: observed({ failure: error }), exit: { code: null, signal: 'SIGKILL' }, interrupted: true,
      handoff: false },
    { name: 'contained cleanup after completed tool calls', observed: observed({ failure: { ...error, cause: 'weekly_limit' }, toolsUsed: true }),
      processCleanup: 'contained' as const, handoff: true, cause: 'weekly_limit' },
    { name: 'uncontained host with no tool calls and clean group', observed: observed({ failure: { ...error, cause: 'weekly_limit' }, toolsUsed: false }),
      processCleanup: 'uncontained' as const, handoff: true, cause: 'weekly_limit' },
    { name: 'uncontained host after completed tool calls', observed: observed({ failure: { ...error, cause: 'weekly_limit' }, toolsUsed: true }),
      processCleanup: 'uncontained' as const, handoff: false, cause: 'weekly_limit' },
    { name: 'uncontained host with residual group processes', observed: observed({ failure: { ...error, cause: 'weekly_limit' }, toolsUsed: false }),
      processCleanup: 'uncontained_residual' as const, handoff: false, cause: 'weekly_limit' },
    { name: 'uncontained host when tool usage is unknown', observed: observed({ failure: { ...error, cause: 'weekly_limit' } }),
      processCleanup: 'uncontained' as const, handoff: false, cause: 'weekly_limit' },
    { name: 'a turn that finished its work', observed: observed({ failure: error, turnCompleted: true }), handoff: false },
    { name: 'an adapter that cannot tell its tools', observed: observed({ failure: error, toolsSettled: undefined }), handoff: false },
    { name: 'a lost manager', observed: observed({ failure: error }), exit: null, handoff: false },
    { name: 'a launch failure', observed: observed({ failure: error }), outcome: { state: 'failed', reason: 'launch' }, handoff: false },
    { name: 'the time limit', observed: observed({ failure: error }), outcome: { state: 'failed', reason: 'timeout' }, handoff: false },
    { name: 'a clean exit without a reply or an error', observed: observed({ outcome: { state: 'failed', reason: 'output' } }),
      exit: { code: 0, signal: null }, handoff: false },
  ] as const;
  for (const { name, observed, handoff, ...rest } of cases) {
    const outcome = 'outcome' in rest ? rest.outcome : observed.outcome;
    const end = readEnd({ observed, outcome, exit: 'exit' in rest ? rest.exit : failed, measured: true,
      interrupted: 'interrupted' in rest, processCleanup: 'processCleanup' in rest ? rest.processCleanup : undefined });
    assert.equal(end.handoffSafe, handoff ? true : undefined, name);
    assert.equal(end.availability?.cause, 'cause' in rest ? rest.cause : undefined, name);
  }
});

test('a request whose turn completed is never handed over, even when the bridge then exits with an error', t => {
  const f = fixture(t), failed = { code: 1, signal: null }, tool = { type: 'command_execution', id: 'tool' };
  f.stream({ type: 'thread.started', thread_id: 'session' }, { type: 'turn.started' },
    { type: 'item.started', item: tool }, { type: 'item.completed', item: tool }, { type: 'turn.completed', usage: null });
  f.reply('done');
  const observed = adapters.codex.read(resume, f.folder, failed);
  const end = readEnd({ observed, outcome: observed.outcome, exit: failed, measured: true });
  assert.equal(end.outcome.state, 'failed');
  assert.equal(end.handoffSafe, undefined);
});

test('a turn a bridge reports as answered before its failure is never handed over', t => {
  const f = fixture(t), failed = { code: 1, signal: null };
  for (const id of ['agy', 'grok'] as const) {
    f.stream({ type: 'thread.started', thread_id: 'session' }, { type: 'turn.started' },
      { type: 'turn.failed', error: { message: 'exited after its reply' }, answered: true });
    const observed = adapters[id].read(resume, f.folder, failed);
    assert.equal(readEnd({ observed, outcome: observed.outcome, exit: failed, measured: true }).handoffSafe, undefined, id);
  }
});

test('bridges that report tool events tell a failed turn without tools from one with a tool cut off', t => {
  const f = fixture(t), failed = { code: 1, signal: null };
  for (const id of ['copilot', 'pi', 'grok', 'codex', 'agy', 'opencode'] as const) {
    for (const running of [false, true]) {
      f.stream({ type: 'thread.started', thread_id: 'session' }, { type: 'turn.started' },
        ...running ? [id === 'codex' || id === 'agy' || id === 'opencode'
          ? { type: 'item.started', item: { type: 'command_execution', id: 'tool' } }
          : { type: 'tool.started', id: 'tool', tool: 'mcp_tool_call', name: 'shell' }] : [],
        { type: 'turn.failed', error: { message: 'Internal server error' } });
      const observed = adapters[id].read(resume, f.folder, failed);
      const end = readEnd({ observed, outcome: observed.outcome, exit: failed, measured: true });
      // OpenCode reports a tool only once it is done, so a failed turn cannot show that none was running.
      assert.equal(end.handoffSafe, !running && id !== 'opencode' ? true : undefined, `${id} ${running}`);
    }
  }
});

test('a Claude API error without text is still the AI\'s own failure', t => {
  const f = fixture(t);
  f.stream({ type: 'system', subtype: 'init', session_id: 'session' },
    { type: 'assistant', session_id: 'session', is_api_error_message: true, api_error: 'overloaded_error', message: { content: [] } },
    { type: 'result', session_id: 'session', is_error: true });
  const observed = adapters.claude.read(resume, f.folder, exit);
  assert.match(observed.failure?.message ?? '', /overloaded_error/);
  const end = readEnd({ observed, outcome: observed.outcome, exit, measured: true });
  assert.equal(end.outcome.state, 'failed');
  assert.equal(end.handoffSafe, true);
});

test('adapter receipts preserve uncertainty, delayed taken and the existing single-attempt owner', t => {
  const f = fixture(t), stdin = new PassThrough();
  const channel = new AgentInputChannel<string>(stdin, adapters.codex.input), sent: string[] = [];
  stdin.on('data', chunk => sent.push(String(chunk)));
  f.stream({ type: 'thread.started', thread_id: 'session' });
  channel.write('run', 'synthetic input', 'one');
  f.append({ type: 'input.accepted', id: 'one' }, { type: 'input.refused', id: 'one' });
  assert.deepEqual(channel.poll(f.folder, 'session').receipts, []);
  f.append({ type: 'input.not_sent', id: 'one' });
  assert.equal(channel.poll(f.folder, 'session').receipts[0]?.outcome, 'uncertain');
  f.append({ type: 'input.uncertain', id: 'one' });
  assert.deepEqual(channel.poll(f.folder, 'session').receipts, []);
  assert.throws(() => channel.write('run', 'same input', 'one'), /already attempted/);
  f.append({ type: 'input.taken', id: 'one' });
  assert.deepEqual(channel.poll(f.folder, 'session').taken, ['run']);
  assert.equal(sent.length, 1);
  f.append({ type: 'input.not_sent', id: 'one', evidence: 'transfer_not_started' });
  assert.throws(() => channel.poll(f.folder, 'session'), /Contradictory/);
  channel.close();
});

test('damaged and oversized lines do not hide later receipts or manufacture a successful result', t => {
  const f = fixture(t), stdin = new PassThrough(), channel = new AgentInputChannel<string>(stdin, adapters.codex.input);
  stdin.resume(); channel.write('run', 'synthetic', 'one');
  writeFileSync(join(f.folder, RUN_FILES.stdout), '{broken\n' + 'x'.repeat(MAX_LINE + 1) + '\n');
  f.append({ type: 'thread.started', thread_id: 'session' }, { type: 'input.taken', id: 'one' }, { type: 'turn.completed', usage: null });
  f.reply('present');
  assert.deepEqual(channel.poll(f.folder, 'session').taken, ['run']);
  assert.deepEqual(adapters.codex.read(start, f.folder, exit).outcome, { state: 'failed', reason: 'output', result: 'present' });
});

test('missing, oversized, invalid UTF-8 and non-file replies fail at the actual bounded file boundary', t => {
  const f = fixture(t);
  f.stream({ type: 'thread.started', thread_id: 'session' }, { type: 'turn.completed', usage: null });
  for (const [text, reason] of [[null, 'missing'], ['x'.repeat(RUN_RESULT_LIMIT + 1), 'too_large'], [Buffer.from([255]), 'unreadable']] as const) {
    if (text !== null) f.reply(text);
    assert.deepEqual(adapters.codex.read(start, f.folder, exit).outcome, { state: 'failed', reason: 'output', resultState: reason });
  }
  rmSync(join(f.folder, RUN_FILES.resultTemp)); mkdirSync(join(f.folder, RUN_FILES.resultTemp));
  assert.deepEqual(adapters.codex.read(start, f.folder, exit).outcome, { state: 'failed', reason: 'output', resultState: 'unreadable' });
});

test('diagnostics require the selected session and structured failure, reset after success, and redact credentials', t => {
  const f = fixture(t), capacity = 'Selected model is at capacity. Please try a different model.';
  f.stream({ type: 'thread.started', thread_id: 'session' }, { type: 'item.completed', item: { type: 'agent_message', text: capacity } },
    { type: 'turn.failed', error: { message: capacity, cause: 'model_capacity' } });
  assert.equal(adapters.codex.read(resume, f.folder, { code: 1, signal: null }).failure?.cause, 'model_capacity');
  f.append({ type: 'turn.completed', usage: null }); f.reply('done');
  assert.equal(adapters.codex.read(resume, f.folder, exit).failure, undefined);
  f.stream({ type: 'result', session_id: 'other', is_error: true, result: capacity, api_error: 'usage_limit_reached' });
  assert.equal(adapters.claude.read(resume, f.folder, exit).failure, undefined);
  f.stream({ type: 'result', session_id: 'session', is_error: true, result: 'Authorization: Bearer synthetic-secret-value' });
  assert.doesNotMatch(adapters.claude.read(resume, f.folder, exit).failure?.message ?? '', /synthetic-secret-value/);
});

test('Claude distinguishes usage windows from other API errors using the provider fields', () => {
  const resetsAt = '2001-02-04T00:00:00.000Z';
  const resetSeconds = 981244800;
  for (const [rateLimitType, cause] of [
    ['five_hour', 'session_limit'], ['seven_day', 'weekly_limit'], ['seven_day_opus', 'model_limit'],
    ['seven_day_sonnet', 'model_limit'], ['seven_day_overage_included', 'model_limit'], ['other', 'usage_limit'],
  ]) assert.deepEqual(claudeLimit('usage_limit_reached', { rateLimitType, resetsAt: resetSeconds }), { cause, resetsAt });
  assert.deepEqual(claudeLimit('usage_limit_reached', {}), { cause: 'usage_limit' });
  assert.deepEqual(claudeLimit('usage_limit_reached', { rateLimitType: 'five_hour', resetsAt: 1e300 }), { cause: 'session_limit' });
  assert.deepEqual(claudeLimit('model_requires_usage_credits', { resetsAt: resetSeconds }), { cause: 'model_limit', resetsAt });
  assert.deepEqual(claudeLimit('model_requires_usage_credits', {}), { cause: 'model_limit' });
  assert.equal(claudeLimit('rate_limit', { rateLimitType: 'seven_day', resetsAt: resetSeconds }), undefined);
});

test('Codex classifies an exhausted window only after a usageLimitExceeded error', () => {
  const quota = { message: 'Rejected', codexErrorInfo: 'usageLimitExceeded' };
  const now = 981244799000, resetsAt = '2001-02-04T00:00:00.000Z';
  const session = { usedPercent: 100, windowDurationMins: 300, resetsAt: 981244800 };
  const weekly = { usedPercent: 100, windowDurationMins: 10_080, resetsAt: 981244800 };
  const read = (error: unknown, windows: unknown) => codexFailure(error, windows, 'Unknown', now);
  assert.deepEqual(read(quota, { secondary: session }), { message: quota.message, cause: 'session_limit', resetsAt });
  assert.deepEqual(read(quota, { primary: weekly }), { message: quota.message, cause: 'weekly_limit', resetsAt });
  assert.deepEqual(read(quota, { primary: { ...weekly, windowDurationMins: 30 * 1440 } }), { message: quota.message, cause: 'usage_limit', resetsAt });
  for (const windows of [{}, { primary: session, secondary: weekly }, { primary: { ...session, usedPercent: 99.99 } },
    { primary: { ...session, resetsAt: 981244799 } }, { primary: session, rateLimitReachedType: 'workspace_member_credits_depleted' }])
    assert.deepEqual(read(quota, windows), { message: quota.message, cause: 'usage_limit' });
  const capacity = 'Selected model is at capacity. Please try a different model.';
  assert.deepEqual(read({ message: capacity }, { primary: session }), { message: capacity });
  assert.equal(read({ ...quota, codexErrorInfo: 'rateLimitExceeded' }, { primary: weekly }).cause, undefined);
  assert.equal(read({ ...quota, codexErrorInfo: 'serverOverloaded' }, {}).cause, 'model_capacity');
});

test('a missing or refused sign-in is one cause for every agent, with its own sign-in command', t => {
  const f = fixture(t), message = 'Refused';
  const codex = { message, cause: 'signed_out', signIn: 'codex login' };
  assert.deepEqual(codexFailure({ message, codexErrorInfo: 'unauthorized' }, {}, 'Unknown'), codex);
  assert.deepEqual(codexFailure({ message, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } }, {}, 'Unknown'), codex);
  assert.deepEqual(codexFailure({ message, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } } }, {}, 'Unknown'), { message });
  assert.deepEqual(copilotFailure({ message, errorType: 'authentication' }), { message, cause: 'signed_out', signIn: 'gh auth login' });
  const words = 'Not logged in · Please run /login';
  f.stream({ type: 'system', subtype: 'init', session_id: 'session' },
    { type: 'assistant', session_id: 'session', is_api_error_message: true, error: 'authentication_failed', api_error: 'no_credential',
      message: { model: '<synthetic>', content: [{ type: 'text', text: words }] } },
    { type: 'result', session_id: 'session', is_error: true, result: words });
  assert.deepEqual(adapters.claude.read(resume, f.folder, exit).failure, { message: words, cause: 'signed_out', signIn: 'claude auth login' });
});

test('an agent refused before its conversation opened keeps the recognized cause, and passes the request on', t => {
  const f = fixture(t), exit = { code: 1, signal: null };
  const refused = { message: 'authentication failed or timed out', cause: 'signed_out', signIn: 'agy login' };
  const read = (error: object) => {
    f.stream({ type: 'turn.failed', error });
    const observed = adapters.agy.read(start, f.folder, exit);
    return { observed, end: readEnd({ observed, outcome: observed.outcome, exit, measured: true }) };
  };
  const { observed, end } = read(refused);
  assert.deepEqual([observed.failure, observed.runFailure], [undefined, refused]);
  assert.deepEqual(end.availability, { cause: 'signed_out', signIn: 'agy login' });
  assert.equal(end.handoffSafe, true);
  // Words without a recognized cause are still not said for a Run whose conversation is unknown.
  assert.equal(read({ message: 'something else' }).observed.runFailure, undefined);
});

test('Copilot distinguishes quota and weekly limits from general rate limits', () => {
  const message = 'Request refused';
  assert.deepEqual(copilotFailure({ message, errorType: 'quota', errorCode: 'additional_spend_limit_reached' }), { message, cause: 'usage_limit' });
  assert.deepEqual(copilotFailure({ message, errorType: 'rate_limit', errorCode: 'user_weekly_rate_limited' }), { message, cause: 'weekly_limit' });
  assert.deepEqual(copilotFailure({ message, errorType: 'rate_limit', errorCode: 'user_model_rate_limited' }), { message });
});

test('provider usage preserves cumulative versus turn counts and never fills missing cache counts with zero', () => {
  assert.deepEqual(codexUsage({ inputTokens: 15, cachedInputTokens: 4, cacheWriteInputTokens: 1, outputTokens: 2 }),
    { scope: 'conversation', counters });
  assert.equal(codexUsage({ inputTokens: 15, cachedInputTokens: 4, outputTokens: 2 }), null);
  assert.equal(codexUsage({ inputTokens: 2, cachedInputTokens: 4, cacheWriteInputTokens: 1, outputTokens: 2 }), null);
  assert.equal(tokenUsage({ input_tokens: 10, output_tokens: 2 }), null);
  assert.deepEqual(tokenUsage({ input_tokens: 10, cache_read_input_tokens: 4, cache_creation_input_tokens: 1, output_tokens: 2 }),
    { scope: 'run', counters });
});

test('one environment builder preserves conversation and operational names across both process boundaries', () => {
  const names = prepareAgentLaunch(compileAgentSetting('codex', { ...defaultAgentSetting('codex'), env: ['CUSTOM_TOKEN'] }, modelListFor({}, 'codex', 'codex')),
    { mode: 'start', path: '/synthetic/bin' }).launch.env;
  assert.deepEqual(names, ['CODEX_HOME', 'CUSTOM_TOKEN']);
  const source = { HOME: '/synthetic/home', CODEX_HOME: '/synthetic/codex', CUSTOM_TOKEN: 'synthetic-secret',
    ANTHROPIC_API_KEY: 'unselected', ALPACAWORK_RUN: 'forged', NODE_OPTIONS: 'forged', LC_ALL: 'C',
    XDG_RUNTIME_DIR: '/synthetic/runtime', DBUS_SESSION_BUS_ADDRESS: 'synthetic-bus', COREPACK_ENABLE_NETWORK: '0' };
  const manager = agentEnvironment(source, '/synthetic/bin', 'http://synthetic.invalid', names);
  const agent = agentEnvironment(manager, '/synthetic/bin', 'http://synthetic.invalid', names);
  assert.deepEqual(agent, manager);
  assert.equal(agent.CUSTOM_TOKEN, source.CUSTOM_TOKEN);
  assert.equal(agent.CODEX_HOME, source.CODEX_HOME);
  assert.equal(agent.XDG_RUNTIME_DIR, source.XDG_RUNTIME_DIR);
  assert.equal(agent.COREPACK_ENABLE_NETWORK, '0');
  assert.equal(agent.DBUS_SESSION_BUS_ADDRESS, source.DBUS_SESSION_BUS_ADDRESS);
  assert.equal(agent.ALPACAWORK_RUN, undefined); assert.equal(agent.NODE_OPTIONS, undefined);
  assert.equal(agent.ANTHROPIC_API_KEY, undefined);
  assert.doesNotMatch(JSON.stringify(names), /synthetic-secret/);

});

test('only a verified later completion supersedes a damaged JSONL line for outcome, not diagnostics', t => {
  const f = fixture(t), capacity = 'Selected model is at capacity. Please try a different model.';
  const json = (value: unknown) => JSON.stringify(value) + '\n';
  const stdout = join(f.folder, RUN_FILES.stdout);
  f.reply('bridge reply');
  const bridgeStart = json({ type: 'thread.started', thread_id: 'session' });
  const bridgeEnd = json({ type: 'turn.completed', usage: { scope: 'run', counters } });
  const nativeEnd = json({ type: 'result', session_id: 'session', is_error: false, result: 'native reply' });
  for (const [id, prefix, end] of [['claude', '', nativeEnd], ['codex', bridgeStart, bridgeEnd]] as const) {
    const read = () => adapters[id].read(resume, f.folder, exit);
    writeFileSync(stdout, prefix + '{broken\n' + end);
    assert.equal(read().outcome.state, 'succeeded', id);
    writeFileSync(stdout, prefix + end + '{broken\n' + json({ type: 'other' }));
    assert.equal(read().outcome.state, 'failed', `${id}: damaged tail`);
    writeFileSync(stdout, prefix + '{broken\n' + json({ type: 'other' }));
    assert.equal(read().outcome.state, 'failed', `${id}: no completion`);
    writeFileSync(stdout, prefix + 'x'.repeat(MAX_LINE + 1) + '\n{broken\n' + end);
    assert.deepEqual(read().outcome, { state: 'failed', reason: 'output',
      ...id === 'claude' ? { resultState: 'too_large' } : { result: 'bridge reply' } }, `${id}: oversized then damaged`);
  }
  writeFileSync(stdout, bridgeStart + bridgeEnd + '{broken\n' + json({ type: 'turn.completed', parent_tool_use_id: 'child' }));
  assert.equal(adapters.codex.read(resume, f.folder, exit).outcome.state, 'failed', 'a child completion cannot repair the root stream');
  writeFileSync(stdout, bridgeStart + bridgeEnd + '{broken\n' + json({ type: 'turn.completed', session_id: 'foreign' }));
  assert.equal(adapters.codex.read(resume, f.folder, exit).outcome.state, 'failed', 'a foreign completion cannot repair the selected session');
  writeFileSync(stdout, nativeEnd + '{broken\n' + json({ type: 'result', session_id: 'other', is_error: false, result: 'child' }));
  assert.equal(adapters.claude.read(resume, f.folder, exit).outcome.state, 'failed', 'a foreign native result cannot repair the selected session');
  writeFileSync(stdout, bridgeStart + '{broken\n' + json({ type: 'turn.failed', error: { message: capacity, cause: 'model_capacity' } }));
  assert.equal(adapters.codex.read(resume, f.folder, exit).outcome.state, 'failed');
  assert.equal(adapters.codex.read(resume, f.folder, exit).failure, undefined, 'damaged output cannot prove a diagnostic');
  writeFileSync(stdout, bridgeStart + '{broken\n' + bridgeEnd + json({ type: 'turn.started' }) + json({ type: 'turn.failed', error: { message: capacity, cause: 'model_capacity' } }));
  assert.equal(adapters.codex.read(resume, f.folder, exit).failure, undefined, 'a later failure cannot recover damaged diagnostic evidence');
  writeFileSync(stdout, '{broken\n' + json({ type: 'result', session_id: 'session', is_error: true, result: capacity, api_error: 'usage_limit_reached' }));
  assert.equal(adapters.claude.read(resume, f.folder, exit).outcome.state, 'failed');
  assert.equal(adapters.claude.read(resume, f.folder, exit).failure, undefined);
});
