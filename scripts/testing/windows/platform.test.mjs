import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { platform } from './dist/index.js';
import { serviceEventName } from './dist/platform/windows-service.js';
import { requestWindowsStop } from './dist/platform/windows-events.js';
import { serviceFixture } from './service-fixture.mjs';

const root = process.env.ALPACAWORK_WINDOWS_TEST_ROOT;
assert(root && process.env.ALPACAWORK_WINDOWS_TEST_SID, 'Run this suite via the Windows workflow');
const kit = dirname(fileURLToPath(import.meta.url));
const fixture = join(kit, 'fixture.mjs');
const { commands, files, paths, run, service, user } = platform;

function area(t) {
  const path = mkdtempSync(join(root, 'case-'));
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return path;
}
async function until(read) {
  const deadline = performance.now() + 8000;
  while (performance.now() < deadline) {
    const value = read();
    if (value) return value;
    await delay(20);
  }
  assert.fail('Timed out waiting for the fixture');
}
function child(action, path, extra) {
  return spawn(process.execPath, [fixture, action, path, ...(extra ? [extra] : [])], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}
const withFile = (path, work) => {
  const fd = openSync(path, 'r+');
  try { return work(fd); } finally { closeSync(fd); }
};

test('shared readers and an exclusive writer arbitrate across processes and release on exit', async t => {
  const path = join(area(t), 'control.lock');
  writeFileSync(path, 'unrelated bytes');
  for (const mode of ['exclusive', 'shared']) {
    const holder = child('lock', path, mode);
    try {
      assert.deepEqual((await once(holder, 'message'))[0], { locked: true });
      assert.equal(withFile(path, files.tryLock), false);
      assert.equal(withFile(path, files.trySharedLock), mode === 'shared');
      assert.equal(readFileSync(path, 'utf8'), 'unrelated bytes');
    } finally { await stop(holder); }
    await until(() => withFile(path, files.tryLock));
  }
  withFile(path, fd => {
    assert(files.tryLock(fd));
    files.unlock(fd);
    assert(files.tryLock(fd));
  });
});

test('a third process sees ownership on both sides of the manager handoff', async t => {
  const directory = area(t), path = join(directory, 'manager.lock'), ready = join(directory, 'manager-ready');
  writeFileSync(path, '');
  const fd = openSync(path, 'r+'), gate = join(directory, 'begin-transfer');
  let manager;
  async function probe() {
    const observer = child('lock', path);
    try { return (await once(observer, 'message'))[0].locked; }
    finally { await stop(observer); }
  }
  try {
    assert(files.tryLock(fd));
    const launching = run.transferManagerLock(process.execPath, [fixture, 'manager', ready, gate],
      { stdio: ['ignore', 'ignore', 'inherit'] }, fd, 'fixture');
    void launching.catch(() => {});
    await until(() => existsSync(gate + '.entered'));
    try { assert.equal(await probe(), false); }
    finally {
      writeFileSync(gate, 'claim the lock');
      manager = await launching;
    }
    await until(() => existsSync(ready));
  } finally { closeSync(fd); }
  try { assert.equal(await probe(), false); }
  finally { if (manager) await stop(manager); }
  assert.equal(await probe(), true);
});

test('a named Job contains detached children and grandchildren until the stop sequence ends', async t => {
  const marker = join(area(t), 'tree');
  const { child: agent, group } = run.spawnGroup(process.execPath, [fixture, 'tree', marker], { stdio: ['pipe', 'ignore', 'inherit'] });
  try {
    const pids = [];
    for (const role of ['tree', 'child', 'grandchild']) {
      const path = marker + '.' + role;
      const pid = await until(() => existsSync(path) && Number(readFileSync(path, 'utf8')));
      pids.push(pid);
    }
    assert(group.started && run.scope(agent.pid));
    assert.equal(group.started, run.started(agent.pid));
    assert.equal(run.bootId(), run.bootId());
    assert(run.processes().some(row => row.pid === agent.pid && row.command.includes(marker)));
    const members = run.groupProcesses(group);
    assert(pids.every(pid => members.includes(pid)), 'every descendant belongs to the Job');
    assert.equal(run.forceStop({ ...group, started: String(BigInt(group.started) + 1n) }), false);
    assert.equal(run.requestStop(group), 'requested');
    await until(() => existsSync(marker + '.requested'));
    assert(pids.every(pid => run.started(pid) !== null));
    const exited = once(agent, 'exit');
    assert(run.forceStop(group));
    await exited;
    await until(() => pids.every(pid => run.started(pid) === null));
    assert.equal(run.groupAlive(group), false);
  } finally { await stop(agent); }
});

test('an external command has no stop listener and inherits the original standard handles', async t => {
  const marker = join(area(t), 'external');
  const { child, group } = run.spawnGroup(process.execPath, [fixture, 'tree', marker, 'stdio'],
    { stdio: ['pipe', 'pipe', 'inherit'] }, { externalEntry: join(kit, 'backend', 'windows-run.js') });
  try {
    assert(group?.started);
    const pids = [];
    for (const role of ['tree', 'child', 'grandchild']) {
      const path = marker + '.' + role;
      pids.push(await until(() => existsSync(path) && Number(readFileSync(path, 'utf8'))));
    }
    const reply = once(child.stdout, 'data');
    child.stdin.write('inherited pipe');
    assert.equal(String((await reply)[0]), 'inherited pipe');
    assert.equal(run.requestStop(group), 'unavailable');
    const exited = once(child, 'exit');
    assert(run.forceStop(group));
    await exited;
    await until(() => pids.every(pid => run.started(pid) === null));
    assert.equal(run.requestStop(group), 'gone');
  } finally { await stop(child); }
});

test('replacing an open file retries and a release pointer switches in one publication', async t => {
  const dir = area(t), pointer = join(dir, 'current');
  assert.equal(files.releasePointer.read(pointer), null);
  files.releasePointer.write(pointer, 'first');
  const holder = child('share', pointer);
  try {
    assert.equal((await once(holder, 'message'))[0], 'locked');
    writeFileSync(pointer + '.release', 'close the reader during the replacement');
    files.releasePointer.write(pointer, 'second');
    assert.equal(files.releasePointer.read(pointer), 'second');
  } finally { await stop(holder); }
  assert.throws(() => files.releasePointer.write(pointer, '..'));
  assert.equal(files.releasePointer.read(pointer), 'second');
});

test('junctions follow their directory and no-follow refuses to open them', t => {
  const dir = area(t), target = join(dir, 'target'), link = join(dir, 'linked');
  mkdirSync(target);
  writeFileSync(join(target, 'note'), 'fixture');
  files.linkDirectory(target, link);
  assert.equal(readFileSync(join(link, 'note'), 'utf8'), 'fixture');
  assert.throws(() => files.openNoFollow(link, constants.O_RDONLY));
  const original = join(dir, 'completed'), destination = join(dir, 'new');
  const fd = files.openNoFollow(original, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try { writeFileSync(fd, 'new file'); files.syncFile(fd); } finally { closeSync(fd); }
  files.publish(original, destination);
  assert.equal(readFileSync(destination, 'utf8'), 'new file');
  assert.throws(() => files.publish(join(target, 'note'), destination), { code: 'EEXIST' });
});

test('Windows PATH and PATHEXT locate npm and batch shims while preserving arguments', t => {
  const dir = area(t), prefix = join(dir, 'prefix with spaces'), pkg = join(dir, 'sample');
  mkdirSync(pkg);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'synthetic-platform-bin', version: '1.0.0', bin: { 'fixture-node': 'cli.cjs' } }));
  writeFileSync(join(pkg, 'cli.cjs'), '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)));');
  const npm = spawnSync(process.execPath, [join(kit, 'node_modules/npm/bin/npm-cli.js'), 'install', '--no-audit', '--no-fund',
    '--offline', '-g', '--prefix', prefix, pkg], { encoding: 'utf8' });
  assert.equal(npm.status, 0, npm.stderr);
  const env = { Path: 'unused', PATH: prefix + ';' + kit, Pathext: '.CMD;.EXE' };
  assert.equal(commands.npmDirectory(prefix), prefix);
  const [shim] = commands.find('fixture-node', env);
  assert(paths.same(shim, join(prefix, 'fixture-node.cmd')));
  const args = ['two words', 'a"b', 'x&y', '%USERNAME%', '日本語', ''];
  const launch = commands.plan(shim, args, env);
  const result = spawnSync(launch.command, launch.args, { ...launch, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), args);
  const batch = join(prefix, 'plain.cmd');
  writeFileSync(batch, '@echo off\r\necho %*\r\n');
  const batchPlan = commands.plan(batch, ['two words', 'a&b'], env);
  const actual = spawnSync(batchPlan.command, batchPlan.args, { ...batchPlan, encoding: 'utf8' });
  assert.equal(actual.status, 0, actual.stderr);
  assert.equal(actual.stdout.trim(), '"two words" "a&b"');
  assert.throws(() => commands.plan(batch, ['line\nsecond'], env));
  const script = join(prefix, 'plain.ps1');
  writeFileSync(script, "echo 'fixture'");
  assert.throws(() => commands.plan(script, [], env), { code: 'ENOEXEC' });
});

test('the host preserves the real path, rejects unsafe names and checks user ownership', t => {
  const dir = area(t);
  mkdirSync(join(dir, 'Mixed Case'));
  assert.equal(paths.normalize(join(dir, 'mixed case').replaceAll('\\', '/').replace(/^./, c => c.toLowerCase())),
    join(dir, 'Mixed Case'));
  assert(paths.contains(dir, join(dir, 'Mixed Case')));
  assert(!paths.contains(dir, dir + '2'));
  assert(paths.sameName('Report.md', 'report.MD'));
  for (const name of ['NUL.txt', 'con .txt', 'COM¹', 'tail.', 'tail ', 'a:b', 'a/b']) assert.equal(paths.validName(name), false, name);
  assert(paths.validName('作業メモ.md'));
  assert.equal(user.owner(), process.env.ALPACAWORK_WINDOWS_TEST_SID);
  assert.equal(user.home({ HOME: dir }), homedir());
  assert.equal(user.isSandboxed(), false);
  assert.equal(user.owns(join(dir, 'Mixed Case'), { directory: true }), true);
  assert.equal(user.owns(kit, { directory: true }), false);
});

test('a standard user can register, verify and delete a matching logon task', t => {
  const directory = area(t);
  const structured = serviceFixture(directory, join(directory, 'stopped'));
  const definition = { name: 'aw-fixture-' + randomUUID(), executable: process.execPath,
    args: structured.args, workingDirectory: directory, environment: structured.environment };
  assert.equal(service.observe(definition).state, 'absent');
  try {
    assert(service.register(definition));
    assert(service.known(definition.name));
    assert.equal(service.observe(definition).state, 'matching');
    assert.equal(service.observe({ ...definition, args: [...definition.args, 'unexpected'] }).state, 'conflict');
    assert(service.unregister(definition));
    assert.equal(service.observe(definition).state, 'absent');
  } finally {
    // A broken comparison still has to clean up the uniquely named fixture task.
    if (service.known(definition.name)) spawnSync('schtasks.exe', ['/Delete', '/TN', definition.name + '-' + user.owner(), '/F'], { windowsHide: true });
  }
});

test('a direct serve drains on request while its detached manager stays alive', async t => {
  const dir = area(t), ready = join(dir, 'serve'), serviceName = 'aw-direct-' + randomUUID();
  const serving = child('service', ready, serviceName);
  const lock = join(dir, 'manager.lock'), managerReady = join(dir, 'manager');
  writeFileSync(lock, '');
  let manager;
  try {
    assert.equal((await once(serving, 'message'))[0], 'listening');
    const fd = openSync(lock, 'r+');
    try {
      assert(files.tryLock(fd));
      manager = await run.transferManagerLock(process.execPath, [fixture, 'manager', managerReady],
        { stdio: ['ignore', 'ignore', 'inherit'] }, fd, 'fixture');
    } finally { closeSync(fd); }
    await until(() => existsSync(managerReady));
    const request = requestWindowsStop(serviceEventName(serviceName));
    assert(request);
    try { await until(() => request.drained()); } finally { request.close(); }
    assert.equal(readFileSync(ready + '.drained', 'utf8'), 'drained');
    assert(run.started(manager.pid));
  } finally {
    await stop(serving);
    if (manager) await stop(manager);
  }
});
