import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const [, , command, ...args] = process.argv;
const sessionID = 'ses_alpacawork_fixture';
const send = row => process.stdout.write(JSON.stringify(row) + '\n');

if (command === 'api' && args[1] === 'experimental.usage.limits') {
  assert.deepEqual(args, ['--standalone', 'experimental.usage.limits']);
  if (existsSync('usage.json')) process.stdout.write(readFileSync('usage.json', 'utf8'));
  else {
    process.stderr.write('Unknown operation (workspace wrk_fixture, Synthetic workspace)\n');
    process.exitCode = 1;
  }
} else if (command === 'api') {
  assert.deepEqual(args.slice(0, 3), ['--standalone', 'session.get', '--param']);
  if (args[3] === `sessionID=${sessionID}`) {
    send({ data: { id: sessionID, location: { directory: process.cwd() } } });
  } else {
    process.stderr.write('HTTP 404 Not Found\n');
    process.exitCode = 1;
  }
} else {
  assert.equal(command, 'run');
  assert.deepEqual(args.slice(0, 5), ['--standalone', '--format', 'json', '--model', 'local/model#review']);
  const resumed = args.length > 5;
  if (resumed) assert.deepEqual(args.slice(5), ['--session', sessionID]);

  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? '{}');
  appendFileSync('opencode-prompts.jsonl', JSON.stringify({ text, resumed, config }) + '\n');
  const event = (type, part, timestamp) => send({ type, sessionID, part, ...(timestamp === undefined ? {} : { timestamp }) });
  if (text === 'disconnect') process.exit(2);
  const spent = { type: 'provider.go-limit', message: 'Weekly usage limit reached.', response: { status: 429, body: '{"limitName":"weekly"}' } };
  if (text === 'spent-first') {
    // Refused at the turn's first model request, OpenCode prints this line alone.
    send({ type: 'error', sessionID, error: spent });
    process.exitCode = 1;
  } else if (text === 'spent-later' || text === 'spent-after-words') {
    event('tool_use', { id: 'tool', tool: 'write', state: { status: 'completed', input: { path: 'notes.md' }, output: 'ok' } });
    if (text === 'spent-after-words') event('text', { messageID: 'progress', text: 'Half done' });
    send({ type: 'error', sessionID, error: spent });
    process.exitCode = 1;
  } else if (text === 'failed') {
    send({ type: 'error', sessionID, error: { type: 'provider', message: 'Synthetic provider rejected the prompt' } });
    process.exitCode = 1;
  } else {
    const message = (messageID, text) => event('text', { messageID, text });
    const finish = (messageID) => event('step_finish', { messageID, reason: 'stop',
      tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 9, write: 0 } } });
    if (text === 'first') {
      message('progress', 'Background work started');
      event('tool_use', { id: 'tool', tool: 'read', state: { status: 'error', input: { path: '.env' },
        error: 'This non-interactive run cannot ask the user for permission, so the request was rejected.' } });
      finish('progress');
      event('background_wait');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (text === 'batched') {
      // The CLI prints steps that were not sent live at the end, each with the time it began and ended.
      const base = Math.floor(Date.now() / 1000) * 1000 - 20_000;
      const start = (messageID, timestamp) => event('step_start', { messageID, type: 'step-start' }, timestamp);
      const step = (messageID, timestamp) => event('step_finish', { messageID, type: 'step-finish', reason: 'stop',
        tokens: { input: 10, output: 1000, reasoning: 0, cache: { read: 9, write: 0 } } }, timestamp);
      start('first-step', base);
      step('first-step', base + 10_000);
      start('second-step', base + 10_000);
      step('second-step', base + 20_000);
      message('answer', 'reply batched');
    } else {
      message('answer', 'reply ');
      message('answer', text);
      finish('answer');
    }
  }
}
