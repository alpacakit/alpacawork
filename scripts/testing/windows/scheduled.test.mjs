import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { platform, productFolders } from './dist/index.js';
import { serviceFixture } from './service-fixture.mjs';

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
  const fixture = serviceFixture(directory, path);
  const definition = { name, executable: process.execPath, args: fixture.args, workingDirectory: directory,
    environment: { ...fixture.environment, FAIL_SERVICE: failure,
      ...(managerRoot ? { TEST_MANAGER_ROOT: managerRoot } : {}) } };
  const starts = () => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(Number) : [];
  try {
    assert(service.register(definition));
    assert(service.start(definition));
    await exercise({ definition, starts, path, task, manager, fixture });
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
    const log = join(productFolders(definition.environment).config, 'services', task + '.log');
    if (existsSync(log)) console.log(readFileSync(log, 'utf8'));
    if (managerRoot) {
      const managerLog = join(managerRoot, 'manager.log');
      if (existsSync(managerLog)) console.log(readFileSync(managerLog, 'utf8'));
    }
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
    assert.equal(user.isSandboxed(), false);
    await t.test('a Job child starting a default console program creates no visible window', async () => {
      const directory = mkdtempSync(join(process.env.ALPACAWORK_WINDOWS_TEST_ROOT, 'console-'));
      const path = join(directory, 'console');
      const { child, group } = run.spawnGroup(process.execPath, [join(kit, 'fixture.mjs'), 'tree', path, 'console'], {
        stdio: ['ignore', 'ignore', 'inherit'],
      }, { kind: 'owned' });
      const exited = once(child, 'exit');
      try {
        const pid = await until(() => existsSync(path + '.console') && Number(readFileSync(path + '.console', 'utf8')));
        assert(group?.started && (await run.groupProcesses(group)).includes(pid));
        await delay(900);
      } finally {
        if (group) run.forceStop(group);
        await exited;
        remove(directory);
      }
    });
    await t.test('the built detached automation can use IPC and starts no console window', async () => {
      const cwd = mkdtempSync(join(process.env.ALPACAWORK_WINDOWS_TEST_ROOT, 'bundle-'));
      const entry = join(cwd, 'entry.mjs'), marker = join(cwd, 'started');
      writeFileSync(entry, `
        import { spawn } from 'node:child_process';
        import { once } from 'node:events';
        import { writeFileSync } from 'node:fs';
        export async function run(_event, context) {
          const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore' });
          await once(child, 'spawn');
          writeFileSync(${JSON.stringify(marker)}, String(child.pid));
          await new Promise(resolve => context.abortSignal.addEventListener('abort', resolve, { once: true }));
          child.kill();
          return {};
        }
      `);
      const { child, group } = run.spawnGroup(process.execPath, [join(kit, 'backend', 'automation-bundle.js')], {
        cwd, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      }, { kind: 'owned' });
      const exited = once(child, 'exit');
      try {
        assert.deepEqual((await once(child, 'message'))[0], { type: 'ready' });
        child.on('message', message => {
          if (message.type === 'before-run') child.send({ type: 'run-permission', permission: { allowed: true } });
        });
        const at = new Date().toISOString();
        child.send({ type: 'launch', launch: { entry, cwd, preview: false, timeoutMinutes: 1,
          event: { kind: 'schedule', ref: at, at, scheduledAt: at, manual: true } } });
        const pid = await until(() => existsSync(marker) && Number(readFileSync(marker, 'utf8')));
        assert(group?.started && (await run.groupProcesses(group)).includes(pid));
        await delay(800);
        assert.equal(run.requestStop(group), 'requested');
        assert.deepEqual(await exited, [0, null]);
        await until(() => run.started(pid) === null);
      } finally {
        if (group && run.groupAlive(group)) run.forceStop(group);
        await exited;
        remove(cwd);
      }
    });
    await t.test('a failure relaunches in the same running task and a graceful stop ends it', () =>
      withTask('once', async ({ definition, starts, path }) => {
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
        assert.equal(service.restarts(definition.name, definition.environment), 1);
        await delay(6000);
        assert.deepEqual(starts(), [first, restarted]);
      }));
    await t.test('a stop requested during the retry interval cancels the pending launch', () =>
      withTask('always', async ({ definition, starts }) => {
        const first = await until(() => starts()[0]);
        await until(() => run.started(first) === null);
        assert(service.stop(definition));
        assert.equal(service.restarts(definition.name, definition.environment), 0);
        await delay(6000);
        assert.deepEqual(starts(), [first]);
      }));
    await t.test('the stopped service reports its last failure when automatic restarts are exhausted', () =>
      withTask('always', async ({ definition, starts, task }) => {
        await until(() => starts()[5], 85_000);
        const observation = await until(() => {
          const state = service.observe(definition);
          return state.running ? null : state;
        });
        assert.equal(observation.failure?.exitCode, 17);
        assert.equal(observation.failure.restarts, 5);
        const statePath = join(productFolders(definition.environment).config, 'services', task + '.state.json');
        assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), { phase: 'exhausted', restarts: 5, lastExitCode: 17 });
        assert.match(readFileSync(observation.failure.log, 'utf8'), /Restart limit reached.*exit code 17/);
        assert.equal(service.restarts(definition.name, definition.environment), 5);
        await delay(6000);
        assert.equal(starts().length, 6);
        assert.equal(new Set(starts()).size, 6);
        console.log('Launcher recorded exhaustion after', starts().length, 'attempts');
      }));
    await t.test('the fixed launcher resolves the selected release again after a restart', () =>
      withTask('', async ({ definition, starts, path, fixture }) => {
        await until(() => starts()[0]);
        assert.equal(readFileSync(path + '.entry', 'utf8'), fixture.initial);
        assert(service.stop(definition));
        const next = fixture.release('second');
        assert(service.start(definition));
        await until(() => starts()[1]);
        assert.equal(readFileSync(path + '.entry', 'utf8'), next);
        assert(service.stop(definition));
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
