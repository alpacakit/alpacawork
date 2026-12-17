/** Small headless peer using the event shapes of the official Antigravity CLI. */
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
const flag = name => args.includes(name) ? args[args.indexOf(name) + 1] : null;
if (flag('--print') === '/usage') {
  assert.equal(flag('--output-format'), 'json');
  assert.equal(JSON.parse(flag('--settings')).disableSlashCommands, false);
  const group = (models, remaining) => ({ description: `Models within this group: ${models}`, buckets: [
    { window: 'weekly', remaining_fraction: remaining, reset_time: '2026-12-08T10:00:00Z' },
    { window: '5h', remaining_fraction: remaining / 2, reset_time: '2026-12-05T09:00:00Z' }] });
  const others = group('Claude Opus 5.5, GPT 6', 1);
  const groups = existsSync('without-gemini') ? [others] : [others, group('Gemini 4 Neon, Gemini 4 Hydrogen', 0.75)];
  if (flag('--log-file')) writeFileSync(flag('--log-file'), 'I1205 server_oauth.go:221] applyAuthResult: email=someone@example.com, authMethod=consumer, quotaProject=\n');
  // A CLI that never answers and ignores the polite signal to stop.
  if (existsSync('hang')) { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); await new Promise(() => {}); }
  console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups } } }));
  process.exit(0);
}
const session = flag('--conversation') ?? 'fixture-conversation';
const compacting = flag('--print') === '/compact';
assert.equal(flag('--output-format'), 'stream-json');
let text = null;
if (!compacting) {
  assert.equal(flag('--input-format'), 'stream-json');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const event = JSON.parse(input);
  assert.equal(event.event, 'user');
  text = event.message.content;
  assert.equal(typeof text, 'string');
}
appendFileSync('agy-calls.jsonl', JSON.stringify({ text, session, resumed: args.includes('--conversation'),
  model: flag('--model'), effort: flag('--effort'), ...args.includes('--add-dir') ? { addDir: flag('--add-dir') } : {} }) + '\n');

const emit = event => process.stdout.write(JSON.stringify(event) + '\n');
const done = (status, response) => emit({ event: 'result', result: { conversation_id: session, status, response,
  usage: { input_tokens: args.includes('--conversation') ? 100 : 70, cache_read_tokens: 25, output_tokens: 6 } } });
const step = (step_index, step_type, state, extra) => emit({ event: 'step_update', step_update:
  { conversation_id: session, step_index, step_type, state, ...extra } });

if (text === 'broken-before-init') {
  // The output breaks before the conversation is known: the Run still has to hear why it was cut off, and nothing of
  // what was said before anyone could check whose conversation it was, in a readable line or in the broken one.
  emit({ event: 'result', result: { conversation_id: '', status: 'ERROR', error: 'words of an unknown conversation' } });
  process.stdout.write('words of an unknown conversation\n');
  process.exit(1);
}
if (text === 'auth') {
  emit({ event: 'result', result: { conversation_id: '', status: 'ERROR', error: 'authentication required' } });
  process.exitCode = 1;
} else {
  emit({ event: 'init', conversation_id: text === 'foreign' ? 'unexpected' : session, init: { model: flag('--model'),
    expanded_commands: compacting ? [{ name: 'compact', type: 'system' }] : [] } });
  if (compacting) {
    if (existsSync('broken-compaction')) { process.stdout.write('{"event":'); process.exit(1); }
    if (!existsSync('missing-checkpoint')) step(3, 'checkpoint', 'DONE');
    done('SUCCESS', '');
  } else {
    if (text === 'first') while (!existsSync('release-turn')) await delay(10);
    if (text === 'broken-mid-tool') {
      step(0, 'user_input', 'DONE');
      process.stdout.write('{broken\n');
      step(1, 'tool', 'ACTIVE', { tool_info: { parameters: {} } });
      emit({ event: 'result', result: { conversation_id: session, status: 'ERROR', error: 'Synthetic backend failure.' } });
      process.exit(3);
    }
    if (text === 'held' || text === 'held-broken' || text === 'held-stopped') {
      const update = (step_index, step_type, extra) => JSON.stringify({ event: 'step_update', step_update:
        { conversation_id: session, step_index, step_type, state: 'DONE', ...extra } }) + '\n';
      const usage = output_tokens => ({ usage: { input_tokens: 10, cache_read_tokens: 20, output_tokens } });
      if (text !== 'held') {
        // The second response cannot have ended before the first one did, so its count waits for its time; then the
        // output breaks, or the CLI goes quiet until the bridge is stopped.
        process.stdout.write(update(0, 'user_input') + update(1, 'agent_response', { duration_seconds: 3, ...usage(90) }) +
          update(2, 'agent_response', { duration_seconds: 60, ...usage(40) }) + (text === 'held-broken' ? '{broken\n' : ''));
        if (text === 'held-broken') process.exit(1);
        await new Promise(() => {});
      }
      // A long tool held back the two responses after it and a checkpoint that says no time. They reach the bridge in
      // pieces cut inside lines, one of them a good while after the rest.
      const held = update(0, 'user_input') + update(1, 'agent_response', { duration_seconds: 3, ...usage(30) }) +
        update(2, 'tool', { tool_info: { name: 'read_file', parameters: {} } }) +
        update(3, 'agent_response', { duration_seconds: 2, ...usage(20) }) + update(4, 'checkpoint', usage(5));
      for (let at = 0; at < held.length; at += 100) {
        process.stdout.write(held.slice(at, at + 100));
        await delay(at === 300 ? 300 : 5);
      }
      done('SUCCESS', 'answer held');
      process.exit(0);
    }
    const start = args.includes('--conversation') ? 4 : 0;
    step(start, 'user_input', 'DONE');
    if (text.startsWith('rejected')) {
      if (text === 'rejected-mid-tool') step(start + 1, 'tool', 'ACTIVE', { tool_info: { parameters: {} } });
      step(start + 2, 'error_message', 'DONE');
      emit({ event: 'result', result: { conversation_id: session, status: 'ERROR', finished_reason: 'error',
        error: text === 'rejected-otherwise' ? 'Synthetic backend failure: quota service unreachable.'
          : 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 121h58m35s.' } });
      if (text === 'rejected-broken') process.stdout.write('{"event":');
      process.exit(3);
    }
    if (text === 'first') {
      const tool = { name: 'run_command', parameters: { CommandLine: 'false' } };
      step(start + 1, 'tool', 'ACTIVE', { tool_info: tool });
      step(start + 1, 'tool', 'DONE', { tool_info: { ...tool, output: 'Created At: 2026-12-01T10:00:00Z\nCompleted At: 2026-12-01T10:00:01Z\nCommand exited with code 1.\n\nNo output from the command.' } });
    }
    if (text === 'failed-tool') {
      const tool = { name: 'read_file', parameters: { Path: '/x/no-such-file.md' } };
      step(start + 1, 'tool', 'ACTIVE', { tool_name: 'read_file', tool_info: tool });
      step(start + 1, 'tool', 'ERROR', { tool_name: 'read_file', tool_info: { ...tool,
        error: { type: 'TOOL_ERROR', message: 'file does not exist' } } });
    }
    if (text === 'unknown-step-state') {
      // First seen in a state this adapter does not know: still a started tool, never a completed one.
      step(start + 1, 'tool', 'CANCELED', { tool_info: { name: 'read_file', parameters: {} } });
    }
    if (text === 'long-broken') {
      // The agent's own failure fills the stored message; the reason must still survive its limit.
      emit({ event: 'result', result: { conversation_id: session, status: 'ERROR',
        error: 'Synthetic backend failure. '.repeat(100) } });
      process.stdout.write('{"event":');
      process.exit(3);
    }
    step(start + 2, 'agent_response', 'DONE', { usage: { input_tokens: 10, cache_read_tokens: 20, output_tokens: 4 } });
    const checkpoint = { usage: { input_tokens: 2, cache_read_tokens: 0, output_tokens: 1 } };
    step(start + 3, 'checkpoint', 'DONE', checkpoint);
    step(start + 3, 'checkpoint', 'DONE', checkpoint);
    done('SUCCESS', `answer ${text}`);
    if (text === 'bad-exit') process.exitCode = 1;
    if (text === 'broken-tail') process.stdout.write('{"event":');
    if (text === 'bad-json-tail') process.stdout.write('{broken\n');
  }
}
