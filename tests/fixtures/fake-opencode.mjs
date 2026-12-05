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
} else if (command === 'api' && args[1] === 'credential.list') {
  // A CLI that never answers and ignores the polite signal to stop.
  if (existsSync('hang-credentials')) { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); await new Promise(() => {}); }
  // Each sign-in with its tokens; only the active one to the fixture workspace is the account.
  const signIn = (orgID, email, active) => ({ integrationID: 'opencode', active,
    value: { type: 'oauth', access: 'fixture-token', refresh: 'fixture-token', metadata: { orgID, email } } });
  send({ data: [signIn('wrk_fixture', 'former@example.com', false), signIn('wrk_other', 'other@example.com', true),
    signIn('wrk_fixture', 'someone@example.com', true)] });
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
  appendFileSync('opencode-prompts.jsonl', JSON.stringify({ text, resumed }) + '\n');
  const event = (type, part) => send({ type, sessionID, part });
  if (text === 'disconnect') process.exit(2);
  if (text === 'failed') {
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
    message('answer', 'reply ');
    message('answer', text);
    finish('answer');
  }
}
