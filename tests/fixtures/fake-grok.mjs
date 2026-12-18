#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
const args = process.argv.slice(2);
const value = name => args[args.indexOf(name) + 1];
const session = value(args.includes('--resume') ? '--resume' : '--session-id');
const promptFile = value('--prompt-file');
const prompt = readFileSync(promptFile, 'utf8');
appendFileSync(process.env.FAKE_GROK_LOG, JSON.stringify({ args, prompt, session, promptFile }) + '\n');
const emit = event => process.stdout.write(JSON.stringify(event) + '\n');
emit({ type: 'available_commands', tools: [], commands: [] });
if (prompt === '/compact') {
  if (process.env.FAKE_GROK_COMPACT === 'fail') { emit({ type: 'error', message: 'synthetic compaction failure' }); process.exit(1); }
  emit({ type: 'text', data: 'Conversation compacted.' });
  emit({ type: 'usage', usage: { input_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 1 } });
  emit({ type: 'end', stopReason: 'end_turn', sessionId: session });
  process.exit(0);
}
if (prompt === 'auth') { emit({ type: 'error', message: 'Not signed in. Run grok login or set XAI_API_KEY.' }); process.exit(1); }
if (prompt === 'nameless-tool-end') {
  emit({ type: 'tool_call_update', status: 'completed', rawOutput: 'done' });
  emit({ type: 'error', message: 'Synthetic tool failure' });
  process.exit(1);
}
if (prompt === 'preempt' || prompt === 'hold') {
  while (!existsSync(process.env.FAKE_GROK_RELEASE)) await delay(10);
}
if (prompt === 'malformed') { process.stdout.write('{broken\n'); process.exit(0); }
if (prompt === 'parallel-spawn') {
  const spawn = id => emit({ type: 'tool_call', toolCallId: id, toolName: 'spawn_subagent', status: 'pending',
    rawInput: { prompt: id, background: false } });
  const finished = id => emit({ type: 'tool_call_update', toolCallId: id, status: 'completed', rawOutput: 'done' });
  const usage = output_tokens => emit({ type: 'usage', usage: { input_tokens: 1, cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0, output_tokens } });
  spawn('spawn-1');
  await delay(40);
  usage(300);
  spawn('spawn-2');
  await delay(40);
  usage(200);
  finished('spawn-1');
  await delay(40);
  usage(150);
  await delay(40);
  usage(100);
  finished('spawn-2');
  await delay(40);
  usage(50);
  emit({ type: 'text', data: 'answer parallel-spawn' });
  emit({ type: 'end', stopReason: 'end_turn', sessionId: session });
  process.exit(0);
}
emit({ type: 'thought', data: 'working' });
if (prompt === 'interrupt') {
  writeFileSync(process.env.FAKE_GROK_READY, '');
  await delay(60000);
}
emit({ type: 'tool_call', toolCallId: 'x1', toolName: 'read_file', status: 'in_progress', rawInput: { path: 'catalog.txt' } });
emit({ type: 'tool_call_update', toolCallId: 'x1', status: 'completed', rawOutput: 'Catalog found\nThree results' });
emit({ type: 'text', data: `answer ${prompt}` });
if (prompt === 'auto-compact') {
  const usage = input_tokens => emit({ type: 'usage', usage: { input_tokens, cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0, output_tokens: 0 } });
  usage(30_000);
  emit({ type: 'auto_compact_started', percentage: 90 });
  emit({ type: 'auto_compact_failed', error: 'Synthetic failure' });
  emit({ type: 'auto_compact_started', percentage: 95 });
  emit({ type: 'auto_compact_completed' });
  usage(7_000);
}
if (prompt === 'measured') {
  const usage = (messageId, output_tokens) => emit({ type: 'usage', messageId,
    usage: { input_tokens: 1, output_tokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
  usage('reply-1', 4);
  usage('reply-1', 4);
  usage('reply-2', 4);
  // Through the daemon a tool-calling reply reads 0 until the daemon reports per-call counts.
  usage('reply-3', 0);
  usage('reply-3', 5);
}
if (prompt === 'disconnect') process.exit(1);
if (prompt === 'no-end') process.exit(0);
if (prompt === 'truncated') { process.stdout.write('{'); process.exit(0); }
emit({ type: 'end', stopReason: prompt === 'refused' ? 'refusal' : 'end_turn',
  sessionId: prompt === 'wrong-session' ? 'wrong' : session, usage: { input_tokens: 1, output_tokens: prompt === 'measured' ? 8 : 2 } });
if (prompt === 'after-end') emit({ type: 'text', data: 'late' });
process.exit(prompt === 'false-success' ? 1 : 0);
