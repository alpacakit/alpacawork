import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { platform } from './dist/index.js';
import { withProcess, QUERY_LIMITED } from './dist/platform/windows-processes.js';
import { processOwner } from './dist/platform/windows-security.js';
import { check as checkWindows, kernel32, native, systemExecutable } from './dist/platform/windows-native.js';
import { check, installedConnection, installedFixture, json } from './installed-fixture.mjs';

const exec = promisify(execFile);

async function listenerPid(url) {
  const address = new URL(url).host;
  const { stdout } = await exec(systemExecutable('netstat.exe'), ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 5000 });
  const listeners = stdout.split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .filter(row => row[0] === 'TCP' && row[1] === address && row[2] === '0.0.0.0:0');
  assert.equal(listeners.length, 1, `Expected one listening process for ${address}`);
  return Number(listeners[0].at(-1));
}

function processToken(pid) {
  const security = native('advapi32.dll');
  const openToken = security.func('int OpenProcessToken(intptr_t, uint32_t, void *)');
  const tokenInfo = security.func('int GetTokenInformation(intptr_t, int, void *, uint32_t, void *)');
  return withProcess(pid, QUERY_LIMITED, handle => {
    const tokenOut = Buffer.alloc(8), elevated = Buffer.alloc(4);
    checkWindows(openToken(handle, 8, tokenOut), 'OpenProcessToken');
    const token = tokenOut.readBigUInt64LE();
    try {
      checkWindows(tokenInfo(token, 20, elevated, elevated.length, Buffer.alloc(4)), 'GetTokenInformation(TokenElevation)');
      return { owner: processOwner(handle), elevated: elevated.readUInt32LE() !== 0 };
    } finally { kernel32().close(token); }
  });
}

test('the npm-installed setup is windowless and idempotent for a standard user', async t => {
  const owner = process.env.ALPACAWORK_WINDOWS_TEST_SID;
  assert.match(owner, /^S-1-5-21-/);
  assert.deepEqual(processToken(process.pid), { owner, elevated: false });
  const root = mkdtempSync(join(process.env.ALPACAWORK_WINDOWS_TEST_ROOT, 'standard-setup-'));
  const { install, command, recordPath, services } = installedFixture(root);
  let sampler;
  let taskName;
  t.after(async () => {
    if (sampler && sampler.exitCode === null) sampler.kill();
    if (taskName || existsSync(recordPath)) await command(['uninstall', '--yes']);
    if (taskName) assert(!platform.service.known(taskName));
    rmSync(root, { recursive: true, maxRetries: 10, retryDelay: 100 });
  });
  try {
    await install('0.0.1');
    sampler = spawn(process.execPath, [join(import.meta.dirname, 'visible-windows.mjs')],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const [desktop] = await once(sampler, 'message');
    t.diagnostic(`Standard-user desktop: ${JSON.stringify(desktop)}`);
    const setup = ['setup', '--yes', '--lang', 'ja-JP', '--no-open'];
    await command(setup);
    const record = json(recordPath);
    assert.equal(record.owner, owner);
    taskName = record.service.name;
    assert(platform.service.known(taskName));

    const { connection, identity } = installedConnection(record.workspace);
    const first = await check(identity, 'identity after standard-user setup');
    assert.equal(first.root, record.workspace);
    assert.equal(first.generation, connection().generation);
    const pid = await listenerPid(connection().url);
    assert.deepEqual(processToken(pid), { owner, elevated: false });
    t.diagnostic(`Listening serve PID ${pid} has standard-user SID ${owner} and TokenElevation=0`);

    const bytes = readFileSync(recordPath);
    await command(setup);
    assert.deepEqual(readFileSync(recordPath), bytes);
    assert.deepEqual(await check(identity, 'identity after second standard-user setup'), first);
    assert.equal(await listenerPid(connection().url), pid);

    const measured = once(sampler, 'message');
    sampler.send('done');
    const [windows] = await measured;
    t.diagnostic(`Standard-user console windows: ${JSON.stringify(windows)}`);
    assert.equal(desktop.stationName, 'WinSta0');
    assert(desktop.session > 0 && windows.samples > 100);
    assert.equal(windows.visible, 0);
  } catch (error) {
    if (error.stdout) t.diagnostic(error.stdout);
    if (error.stderr) t.diagnostic(error.stderr);
    if (existsSync(services)) for (const file of readdirSync(services).filter(name => name.endsWith('.log')))
      t.diagnostic(readFileSync(join(services, file), 'utf8').slice(-16000));
    throw error;
  }
});
