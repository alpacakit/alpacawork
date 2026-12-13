import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { judgeClaudeExecutable, runClaudeJudge } from '@alpacawork/backend/test-dist/agents/adapters/judge-claude.js';

test('the Claude judgment transport accepts thinking metadata and rejects tools or unknown output', async t => {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-judge-transport-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const f = { root, executable: join(root, 'judge-fixture.sh') };
  writeFileSync(f.executable, '', { mode: 0o700 });
  const savedState = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = f.root;
  t.after(() => { if (savedState === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = savedState; });
  const model = 'claude-haiku-synthetic';
  const init = { type: 'system', subtype: 'init', model, tools: [], mcp_servers: [], skills: [] };
  const assistant = { type: 'assistant', message: { model, content: [{ type: 'text', text: 'Synthetic' }] } };
  const thinking = { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 258, estimated_tokens_delta: 208,
    session_id: randomUUID(), uuid: randomUUID() };
  const result = { type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: '{"pass":true,"reason":"Synthetic"}',
    total_cost_usd: 0.00021, modelUsage: { [model]: { inputTokens: 2, outputTokens: 3 } } };
  const emit = (rows: unknown[]) => {
    writeFileSync(f.executable, '#!/bin/sh\n/bin/cat >/dev/null\n/bin/cat <<\'END_OUTPUT\'\n' + rows.map(row => JSON.stringify(row)).join('\n') + '\nEND_OUTPUT\n');
  };
  emit([init, thinking, { type: 'assistant', message: { model, content: [{ type: 'thinking', thinking: 'Synthetic' }] } }, assistant,
    { type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } }, result]);
  const accepted = await runClaudeJudge(f.executable, '{}', AbortSignal.timeout(3000));
  assert.equal(accepted.kind, 'answer');
  assert.equal(accepted.usage?.costUsd, 0.00021);
  for (const terminal of [
    { ...result, subtype: 'error_during_execution', is_error: true },
    { ...result, subtype: 'new_result_format', is_error: undefined },
  ]) {
    emit([init, thinking, terminal]);
    const failed = await runClaudeJudge(f.executable, '{}', AbortSignal.timeout(3000));
    assert.equal(failed.kind, 'failed');
    assert.equal(failed.usage?.costUsd, 0.00021);
  }
  for (const rows of [
    [{ ...init, tools: ['Bash'] }, assistant, result],
    [init, { type: 'user', message: { content: [{ type: 'tool_result' }] } }, assistant, result],
    [init, thinking, { type: 'assistant', message: { model, content: [{ type: 'tool_use', name: 'Read' }] } }, assistant, result],
    [init, { ...thinking, unexpected: true }, assistant, result],
    [init, { ...thinking, session_id: [] }, assistant, result],
    [init, { type: 'system', subtype: 'future_event' }, assistant, result],
    [init, 42, assistant, result],
    [{ ...init, model: 'claude-sonnet-synthetic' }, assistant, result],
  ]) {
    emit(rows);
    assert.equal((await runClaudeJudge(f.executable, '{}', AbortSignal.timeout(3000))).kind, 'failed');
  }
  const observed = join(f.root, 'unsafe-material.txt');
  writeFileSync(f.executable, `#!/bin/sh
/bin/cat >> '${observed}'
printf '%s' '{"type":"system","subtype":"hook_started"}'
`);
  assert.equal((await runClaudeJudge(f.executable, 'first', AbortSignal.timeout(3000))).kind, 'failed');
  assert.equal((await runClaudeJudge(f.executable, 'second', AbortSignal.timeout(3000))).kind, 'failed');
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { runClaudeJudge } from '@alpacawork/backend/test-dist/agents/adapters/judge-claude.js';
    console.log((await runClaudeJudge(process.argv[1], 'after restart', AbortSignal.timeout(3000))).kind);
  `, f.executable], { encoding: 'utf8' }).trim(), 'failed');
  assert.equal(readFileSync(observed, 'utf8'), 'first');
  writeFileSync(f.executable, `#!/bin/sh
/bin/cat >> '${observed}'
printf '%s' '{"type":"tool_progress","tool_use_id":"synthetic","tool_name":"Bash"}'
`);
  assert.equal((await runClaudeJudge(f.executable, 'tool progress', AbortSignal.timeout(3000))).kind, 'failed');
  assert.equal((await runClaudeJudge(f.executable, 'repeated progress', AbortSignal.timeout(3000))).kind, 'failed');
  assert.equal(readFileSync(observed, 'utf8'), 'firsttool progress');
  const saved = process.env.CLAUDE_CONFIG_DIR;
  t.after(() => { if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; });
  process.env.CLAUDE_CONFIG_DIR = join(f.root, 'managed-fixture');
  mkdirSync(process.env.CLAUDE_CONFIG_DIR);
  writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, 'managed-settings.json'), '{}');
  emit([init, assistant, result]);
  assert.equal(judgeClaudeExecutable(), null);
  assert.equal((await runClaudeJudge(f.executable, '{}', AbortSignal.timeout(3000))).kind, 'failed');
});

test('the folder judge releases real input after verification in the same process', async t => {
  const root = mkdtempSync(join(tmpdir(), 'alpacawork-folder-judge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = root;
  t.after(() => { if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous; });
  const executable = join(root, 'judge'), received = join(root, 'received');
  const model = 'claude-haiku-synthetic';
  const tools = ['list', 'get', 'put', 'edit'].map(name => 'mcp__folder__' + name);
  const init = { type: 'system', subtype: 'init', model, tools, mcp_servers: [{ name: 'folder', status: 'connected' }],
    skills: [], agents: ['NewBuiltin'], slash_commands: [], session_id: 'synthetic-session' };
  const result = { type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'OK',
    session_id: init.session_id, modelUsage: { [model]: { inputTokens: 2, outputTokens: 3 } } };
  const assistant = (content: unknown[]) => ({ type: 'assistant', message: { model, content } });
  const text = (value: string) => assistant([{ type: 'text', text: value }]);
  const use = { type: 'tool_use', name: 'mcp__folder__get', id: 'use-1' };
  const response = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'use-1' }] } };
  const output = (rows: unknown[]) => ["/bin/cat <<'END_OUTPUT'", ...rows.map(row => JSON.stringify(row)), 'END_OUTPUT'];
  const emit = (first: unknown[], second: unknown[], beforeResult: string[] = []) => writeFileSync(executable, [
    '#!/bin/sh', 'read -r first || exit 1', `printf '%s\n' "$first" >> '${received}'`,
    ...output(first.slice(0, -1)), ...beforeResult, ...output(first.slice(-1)), 'read -r second || exit 1', `printf '%s\n' "$second" >> '${received}'`, ...output(second),
  ].join('\n') + '\n', { mode: 0o700 });
  let opened = 0, verified = 0;
  const options = { model: 'haiku', effort: 'low', systemPrompt: 'Test', folder: { open() {
    opened++;
    return { configPath: join(root, 'mcp.json'), verified: () => { verified++; }, revoke() {}, close: async () => {} };
  } } };
  const call = () => runClaudeJudge(executable, 'synthetic instruction', AbortSignal.timeout(3000), undefined, undefined, options);
  const receivedMessages = () => readFileSync(received, 'utf8').trim().split('\n').map(line => JSON.parse(line).message.content);
  const first = [init, text('OK'), result];
  const second = [init, assistant([use]), response, text('saved'), { ...result, result: '{"saved":true}', num_turns: 2 }];
  emit([{ ...init, tools: [...tools, 'Agent'] }, text('OK'), result], second);
  assert.equal((await call()).kind, 'failed');
  emit([init, { type: 'user', message: { content: 'unexpected' } }, result], second);
  assert.equal((await call()).kind, 'failed');
  assert.deepEqual(receivedMessages(), ['Reply with OK.', 'Reply with OK.']);
  assert.equal(verified, 0);
  emit(first, [{ ...init, tools: [...tools, 'Bash'] }, ...second.slice(1)]);
  assert.equal((await call()).kind, 'failed');
  assert.equal(verified, 0);
  // Write the managed setting after startup, immediately before emitting the first result.
  const managed = join(root, 'managed-settings.json');
  emit(first, second, [`printf '{}' > '${managed}'`]);
  assert.equal((await call()).kind, 'failed');
  assert.equal(verified, 0);
  assert.equal(receivedMessages().at(-1), 'Reply with OK.');
  rmSync(managed);
  emit(first, second);
  const accepted = await call();
  assert.equal(accepted.kind, 'answer');
  assert.equal(opened, 5);
  assert.equal(verified, 1);
  assert.deepEqual(receivedMessages(), ['Reply with OK.', 'Reply with OK.', 'Reply with OK.', 'synthetic instruction',
    'Reply with OK.', 'Reply with OK.', 'synthetic instruction']);
});
