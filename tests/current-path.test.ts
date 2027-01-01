/** The PATH a terminal opened now would have, and how a running server takes it in. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { extendPath } from '@alpacawork/core';
import { posixTerminalPath } from '../packages/core/dist/platform/posix-terminal-path.js';
import { pathRefresher } from '@alpacawork/backend/test-dist/current-path.js';
import { terminalPath } from '@alpacawork/backend/test-dist/agents/probe.js';

function home(t: TestContext, profile: string) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'alpacawork-current-path-')));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  writeFileSync(join(path, '.bash_profile'), profile);
  return path;
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pidIn = (file: string) => Number(readFileSync(file, 'utf8'));
async function ended(pid: number) {
  for (let at = 0; at < 200 && alive(pid); at++) await delay(20);
  return !alive(pid);
}

test('the shell tells its PATH whatever its startup files print or leave running', async t => {
  const path = home(t, 'printf welcome; echo warning >&2; sleep 30 & echo $! > "$HOME/left"; export PATH="/added by/the profile:/usr/bin"\n');
  const started = performance.now();
  try {
    assert.equal(await posixTerminalPath({ HOME: path, PATH: '/usr/bin:/bin' }, 10_000, '/bin/bash'), '/added by/the profile:/usr/bin');
    assert.ok(performance.now() - started < 8_000, 'it waited for what the profile left running');
    assert.ok(alive(pidIn(join(path, 'left'))), 'what the profile started is the user\'s, and stays');
  } finally { process.kill(pidIn(join(path, 'left'))); }
});

test('a shell that does not answer is ended in time, and one that cannot start or ends says so', async t => {
  const path = home(t, 'echo $$ > "$HOME/shell"; sleep 30\n');
  await assert.rejects(posixTerminalPath({ HOME: path, PATH: '/usr/bin:/bin' }, 700, '/bin/bash'), /no answer in 700 ms/);
  assert.ok(existsSync(join(path, 'shell')));
  assert.ok(await ended(pidIn(join(path, 'shell'))), 'the shell was left running');
  await assert.rejects(posixTerminalPath({ HOME: home(t, 'exit 3\n') }, 10_000, '/bin/bash'), /ended without one/);
  await assert.rejects(posixTerminalPath({ HOME: path }, 10_000, join(path, 'no-such-shell')), /ENOENT/);
});

test('a shell that ends without its PATH is not waited for past the limit when it left the output open', async t => {
  for (const end of ['exit 0', 'exec false', 'kill -9 $$']) {
    const path = home(t, `sleep 30 & echo $! > "$HOME/left"; ${end}\n`);
    try {
      await assert.rejects(posixTerminalPath({ HOME: path, PATH: '/usr/bin:/bin' }, 700, '/bin/bash'), /no answer in 700 ms/, end);
      assert.ok(alive(pidIn(join(path, 'left'))), 'what the profile started is the user\'s, and stays');
    } finally { process.kill(pidIn(join(path, 'left'))); }
  }
});

test('the kept process starts the shell, never the asking process; when it is lost or the shell is silent the question fails and the next one works', async t => {
  const path = home(t, ''), env = { HOME: path, PATH: '/usr/bin:/bin' }, parent = join(path, 'parent'), shell = join(path, 'shell');
  // This user's own shell is asked, whichever it is.
  const profile = (then: string) => {
    rmSync(parent, { force: true });
    for (const file of ['.bash_profile', '.zprofile', '.profile']) writeFileSync(join(path, file), `echo $$ > "$HOME/shell"; echo $PPID > "$HOME/parent"; ${then}\n`);
  };
  const answers = async () => {
    profile('export PATH="/added:$PATH"');
    assert.match(await terminalPath(env, 10_000), /(^|:)\/added:/);
    return pidIn(parent);
  };
  const starter = await answers();
  assert.notEqual(starter, process.pid);
  assert.equal(await answers(), starter);

  profile('exec sleep 30');
  await assert.rejects(terminalPath(env, 700), /no answer in 700 ms/);
  assert.equal(await answers(), starter, 'a silent shell does not cost the kept process');

  const asking = async () => { while (!existsSync(parent) || !pidIn(parent)) await delay(20); };
  profile('exec sleep 30');
  const lost = assert.rejects(terminalPath(env, 10_000), /ended without its PATH/);
  await asking();
  process.kill(starter, 'SIGKILL');
  await lost;
  assert.ok(await ended(pidIn(shell)), 'a silent shell outlived the kept process');
  const next = await answers();
  assert.notEqual(next, starter);

  // The shell has ended, without its PATH: what its files left running is the user's.
  profile('sleep 30 & echo $! > "$HOME/left"; exit 0');
  const without = assert.rejects(terminalPath(env, 10_000), /ended without its PATH/);
  await asking();
  await ended(pidIn(shell));
  await delay(100);
  process.kill(next, 'SIGKILL');
  await without;
  try { await delay(200); assert.ok(alive(pidIn(join(path, 'left')))); } finally { process.kill(pidIn(join(path, 'left'))); }

  profile('exec sleep 30');
  const owner = spawn(process.execPath, ['--input-type=module', '-e',
    `const { terminalPath } = await import(${JSON.stringify(import.meta.resolve('@alpacawork/backend/test-dist/agents/probe.js'))}); await terminalPath(${JSON.stringify(env)}, 10_000);`], { stdio: 'ignore' });
  await asking();
  owner.kill('SIGKILL');
  assert.ok(await ended(pidIn(shell)), 'a silent shell outlived the process that asked');
});

test('only folders the PATH does not have are added, after its own', () => {
  assert.equal(extendPath('/b:/a', '/a:/new:/b/:/new'), '/b:/a:/new');
  assert.equal(extendPath('/a::/a', '/b'), '/a::/a:/b', 'the PATH in use stays as written');
  assert.equal(extendPath('/a', '.:relative::~/bin'), '/a', 'a folder that depends on where a command runs is not added');
  assert.equal(extendPath('', '/a'), '/a');
});

test('each refresh starts from the first PATH, is shared while it runs, and changes nothing when it fails', async t => {
  const errors = t.mock.method(console, 'error', () => {});
  const env: NodeJS.ProcessEnv = { PATH: '/service' }, asked: (string | undefined)[] = [];
  let answer = async () => '/terminal/1:/installed';
  const refresh = pathRefresher(env, async given => { asked.push(given.PATH); return answer(); });
  await Promise.all([refresh(), refresh()]);
  assert.equal(env.PATH, '/service:/terminal/1:/installed');
  assert.deepEqual(asked, ['/service']);
  // Some tools give every terminal a folder of its own.
  answer = async () => '/terminal/2:/installed';
  await refresh();
  assert.equal(env.PATH, '/service:/terminal/2:/installed');
  assert.deepEqual(asked, ['/service', '/service']);
  answer = async () => { throw new Error('no answer'); };
  await refresh();
  assert.equal(env.PATH, '/service:/terminal/2:/installed');
  assert.equal(errors.mock.callCount(), 1);
  answer = async () => '/later';
  await refresh();
  assert.equal(env.PATH, '/service:/later');
});
