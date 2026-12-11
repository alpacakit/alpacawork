import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { platform } from './dist/index.js';

const { service, user, run } = platform;
const kit = dirname(fileURLToPath(import.meta.url));

async function until(read, timeout = 15_000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = read();
    if (value) return value;
    await delay(50);
  }
  assert.fail('Timed out waiting for the scheduled service');
}

function scheduler(operation, task, ...args) {
  return spawnSync('schtasks.exe', [operation, '/TN', task, ...args], { windowsHide: true, encoding: 'utf8' });
}
function result(task) {
  const info = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    `(Get-ScheduledTaskInfo -TaskName '${task}').LastTaskResult`], { windowsHide: true, encoding: 'utf8', timeout: 5000 });
  assert.equal(info.status, 0, info.stderr);
  assert.match(info.stdout.trim(), /^\d+$/);
  return Number(info.stdout.trim());
}

function remove(directory) {
  rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

async function withTask(failure, exercise, { detachedManager = false } = {}) {
  const directory = mkdtempSync(join(process.env.ALPACAWORK_WINDOWS_TEST_ROOT, 'desktop-'));
  const path = join(directory, 'starts');
  const managerRoot = detachedManager && mkdtempSync(join(process.env.ALPACAWORK_WINDOWS_TEST_ROOT, 'desktop-manager-'));
  const manager = () => {
    if (!managerRoot) return null;
    const marker = join(managerRoot, 'process');
    return existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')) : null;
  };
  const name = 'aw-desktop-' + randomUUID(), task = name + '-' + user.owner();
  const definition = { name, executable: process.execPath, launcher: join(kit, 'dist', 'platform', 'windows-service-entry.js'),
    args: ['--', join(kit, 'fixture.mjs'), 'service', path], workingDirectory: directory,
    environment: { HOME: user.home(), PATH: kit, XDG_CONFIG_HOME: directory, FAIL_SERVICE: failure,
      ...(managerRoot ? { TEST_MANAGER_ROOT: managerRoot } : {}) } };
  const starts = () => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(Number) : [];
  try {
    assert(service.register(definition));
    assert(service.start(definition));
    await exercise({ definition, starts, path, task, manager });
    assert(service.unregister(definition));
    remove(directory);
    assert(!existsSync(directory));
    if (managerRoot) {
      const { pid, birth } = manager();
      assert(birth && run.started(pid) === birth, 'The detached Run manager must survive task shutdown and directory removal');
      console.log('Service directory removed while detached Run manager', pid, 'was still running');
    }
  } catch (error) {
    console.log(scheduler('/Query', task, '/V', '/FO', 'LIST').stdout);
    throw error;
  } finally {
    if (service.known(name)) {
      scheduler('/End', task);
      scheduler('/Delete', task, '/F');
    }
    const detached = manager();
    if (detached?.birth && run.started(detached.pid) === detached.birth) {
      process.kill(detached.pid);
      await until(() => run.started(detached.pid) !== detached.birth);
    }
    if (managerRoot) remove(managerRoot);
    remove(directory);
  }
}

async function verifyStop({ definition, starts, path, task, manager }, stop) {
  const serving = await until(() => starts()[0]);
  const launcher = Number(readFileSync(path + '.launcher', 'utf8'));
  const detached = await until(manager);
  const processes = [launcher, serving].map(pid => ({ pid, birth: run.started(pid) }));
  assert(processes.every(({ birth }) => birth));
  assert(detached.birth && run.started(detached.pid) === detached.birth);
  assert(service.observe(definition).running);

  const requestedAt = performance.now();
  stop(definition, task);
  await until(() => processes.every(({ pid, birth }) => run.started(pid) !== birth),
    15_000 - (performance.now() - requestedAt));
  console.log('Launcher and serve stopped in', Math.round(performance.now() - requestedAt), 'ms');
  assert.equal(service.observe(definition).running, false);
  assert.equal(readFileSync(path + '.drained', 'utf8'), 'drained');
  assert.deepEqual(starts(), [serving]);
}

test('the scheduled service stays windowless throughout recovery and shutdown', async t => {
  const sampler = spawn(process.execPath, [join(kit, 'visible-windows.mjs')],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const [desktop] = await once(sampler, 'message');
  try {
    assert.equal(desktop.stationName, 'WinSta0');
    assert(desktop.session > 0);
    console.log('Desktop before task:', desktop);
    await t.test('a failure relaunches in the same running task and a graceful stop ends it', () =>
      withTask('once', async ({ definition, starts, path, task }) => {
        const first = await until(() => starts()[0]);
        await until(() => run.started(first) === null);
        const failedAt = performance.now();
        assert(service.observe(definition).running);
        const restarted = await until(() => starts()[1]);
        const elapsed = Math.round(performance.now() - failedAt);
        assert(elapsed >= 4000, `Retry occurred after ${elapsed} ms`);
        assert.notEqual(first, restarted);
        console.log('Serve relaunched after', elapsed, 'ms');
        assert(service.stop(definition));
        assert.equal(readFileSync(path + '.drained', 'utf8'), 'drained');
        assert.equal(service.observe(definition).running, false);
        assert.equal(result(task), 0);
        await delay(6000);
        assert.deepEqual(starts(), [first, restarted]);
      }));
    await t.test('a stop requested during the retry interval cancels the pending launch', () =>
      withTask('always', async ({ definition, starts, task }) => {
        const first = await until(() => starts()[0]);
        await until(() => run.started(first) === null);
        assert(service.stop(definition));
        assert.equal(result(task), 0);
        await delay(6000);
        assert.deepEqual(starts(), [first]);
      }));
    await t.test('the retry limit ends the task with the last failure', () =>
      withTask('always', async ({ definition, starts, task }) => {
        await until(() => starts()[3], 35_000);
        await until(() => !service.observe(definition).running);
        assert.equal(result(task), 17);
        await delay(6000);
        assert.equal(starts().length, 4);
        assert.equal(new Set(starts()).size, 4);
        console.log('Task stopped after', starts().length, 'attempts with exit code', result(task));
      }));
    const options = { detachedManager: true };
    await t.test('/End stops the launcher and serve while leaving the detached Run manager alive', () =>
      withTask('', fixture => verifyStop(fixture, (_definition, task) => {
        const ended = scheduler('/End', task);
        assert.equal(ended.status, 0, ended.stderr);
      }), options));
    await t.test('service.stop waits for durable writes before ending a task with a lingering serve', () =>
      withTask('', fixture => verifyStop(fixture, (definition) => {
        assert(service.stop(definition));
      }), options));
  } finally {
    const measured = once(sampler, 'message');
    sampler.send('done');
    const [windows] = await measured;
    console.log('Task console windows:', windows);
    assert(windows.samples > 100);
    assert.equal(windows.visible, 0);
  }
});
