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
async function until(read, timeout) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = read();
    if (value) return value;
    await delay(50);
  }
  assert.fail('Timed out waiting for Task Scheduler');
}

test('the interactive task stays windowless, restarts a failure and stays stopped after draining', async t => {
  const dir = mkdtempSync(join(process.env.ALPACAWORK_WINDOWS_TEST_ROOT, 'desktop-'));
  const path = join(dir, 'starts');
  const fixture = join(kit, 'fixture.mjs');
  const name = 'aw-desktop-' + randomUUID(), task = name + '-' + user.owner();
  const definition = { name, executable: process.execPath, args: [fixture, 'service', path], workingDirectory: dir,
    environment: { HOME: user.home(), PATH: kit, XDG_CONFIG_HOME: dir, FAIL_FIRST: 'true' } };
  const sampler = spawn(process.execPath, [join(kit, 'visible-windows.mjs')],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const desktopReady = once(sampler, 'message');
  const starts = () => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(Number) : [];
  try {
    const [desktop] = await desktopReady;
    assert.equal(desktop.stationName, 'WinSta0');
    assert(desktop.session > 0);
    console.log('Desktop before task:', desktop);
    assert(service.register(definition));
    assert(service.start(definition));
    const first = await until(() => starts()[0], 15_000);
    const firstAt = performance.now();
    await until(() => run.started(first) === null, 15_000);
    await t.test('the scheduler restarts a nonzero exit after its retry interval', async () => {
      try {
        const restarts = await until(() => starts()[1] && starts(), 100_000);
        const elapsed = Math.round(performance.now() - firstAt);
        assert(elapsed >= 55_000, `Retry occurred after ${elapsed} ms`);
        assert.notEqual(restarts[0], restarts[1]);
        console.log('Task relaunched after failure in', elapsed, 'ms');
      } catch (error) {
        const detail = spawnSync('powershell.exe', ['-NoProfile', '-Command', `
          Get-ScheduledTaskInfo -TaskName '${task}' | Format-List
          Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-TaskScheduler/Operational';StartTime=(Get-Date).AddMinutes(-5)} |
            Where-Object { $_.Message -like '*${task}*' } | Format-List Id,TimeCreated,Message
        `], { windowsHide: true, encoding: 'utf8', timeout: 5_000 });
        console.log(detail.stdout, detail.stderr);
        throw error;
      }
    });
    await t.test('a graceful stop drains and leaves the task stopped', async () => {
      if (!service.observe(definition).running) assert(service.start(definition));
      const beforeStop = await until(() => starts()[1] && starts(), 15_000);
      assert(service.observe(definition).running);
      assert(service.stop(definition));
      assert.equal(readFileSync(path + '.drained', 'utf8'), 'drained');
      assert.equal(service.observe(definition).running, false);
      // One full restart interval: a graceful stop must not be accounted as failure.
      await delay(65_000);
      assert.deepEqual(starts(), beforeStop);
      assert(service.unregister(definition));
    });
  } finally {
    let windows;
    if (sampler.connected) {
      const measured = once(sampler, 'message');
      sampler.send('done');
      [windows] = await measured;
      console.log('Task console windows:', windows);
    }
    if (service.known(name)) {
      spawnSync('schtasks.exe', ['/End', '/TN', task], { windowsHide: true });
      spawnSync('schtasks.exe', ['/Delete', '/TN', task, '/F'], { windowsHide: true });
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    assert(windows?.samples > 100);
    assert.equal(windows.visible, 0);
  }
});
