/**
 * Real Windows platform adapter tests executed under a standard (non-admin) Windows user,
 * plus an interactive Task Scheduler lifecycle & window-count test when run in an interactive session.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { platform, processIdentity, sameProcess, type ServiceDefinition } from '@alpacawork/core';

const isWindows = process.platform === 'win32';
const isInteractiveTaskTest = isWindows && process.env.ALPACAWORK_WIN_INTERACTIVE_TASK_TEST === '1';
const coreEntryUrl = new URL('../packages/core/dist/index.js', import.meta.url).href;

function makeWorkDir(t: import('node:test').TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function until(check: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (check()) return;
    await delay(50);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

const isPidAlive = (pid: number) => platform.run.started(pid) !== null;

test('Windows user SID, home ignoring HOME, standard non-admin token, and DACL private file check', { skip: !isWindows && 'Windows only' }, t => {
  const dir = makeWorkDir(t, 'aw-win-user-');
  assert.equal(platform.target, 'win32-x64');
  assert.equal(platform.telemetryOs(), null);

  const owner = platform.user.owner();
  assert.match(owner, /^S-1-5-21-\d+-\d+-\d+-\d+$/, `expected user SID, got ${owner}`);

  // home() must follow Windows profile and ignore POSIX HOME overrides.
  assert.equal(platform.paths.same(platform.user.home({ HOME: 'C:\\FakePosixHome' }), homedir()), true);
  assert.equal(platform.paths.same(platform.user.home({ USERPROFILE: dir, HOME: 'C:\\FakePosixHome' }), dir), true);

  if (process.env.ALPACAWORK_WIN_EXPECT_STANDARD_USER === '1') {
    assert.equal(platform.user.isPrivileged(), false, 'standard user must not be elevated');
  }
  assert.equal(platform.isSandboxed(), false);

  const secret = join(dir, 'secret.json');
  writeFileSync(secret, '{"secret":true}\n');
  platform.user.restrictPrivateFile(secret);
  assert.equal(platform.user.checkPrivateFile(secret), 'ok');

  // Grant read access to Users (*S-1-5-32-545) and confirm DACL check rejects it.
  const grant = spawnSync('icacls.exe', [secret, '/grant', '*S-1-5-32-545:(R)'], { encoding: 'utf8', windowsHide: true });
  assert.equal(grant.status, 0, grant.stderr || grant.stdout);
  assert.equal(platform.user.checkPrivateFile(secret), 'permissions');

  platform.user.restrictPrivateFile(secret);
  assert.equal(platform.user.checkPrivateFile(secret), 'ok');
});

test('Windows real NTFS path normalization restores drive case and directory casing', { skip: !isWindows && 'Windows only' }, t => {
  const dir = makeWorkDir(t, 'aw-win-paths-');
  const mixed = join(dir, 'AlphaBeta', 'SubFolder');
  mkdirSync(mixed, { recursive: true });
  const lowered = mixed.toLowerCase().replace(/\\/g, '/');
  const normalized = platform.paths.normalize(lowered, { real: true });
  assert.match(normalized, /^[A-Z]:\\/);
  assert.ok(normalized.endsWith('\\AlphaBeta\\SubFolder'), `expected real NTFS casing, got ${normalized}`);
  assert.equal(platform.paths.same(lowered, normalized), true);
  assert.equal(platform.paths.contains(dir.toLowerCase(), normalized), true);
});

test('Windows LockFileEx cross-process mutual exclusion, shared locks, and zero-gap lock handoff', { skip: !isWindows && 'Windows only' }, async t => {
  const dir = makeWorkDir(t, 'aw-win-lock-');
  const lockPath = join(dir, 'manager.lock');

  // Cross-process exclusive vs shared conflict and release on kill.
  const holderScript = `
    import { openSync } from 'node:fs';
    import { platform } from ${JSON.stringify(coreEntryUrl)};
    const fd = openSync(${JSON.stringify(lockPath)}, 'w');
    if (!platform.files.tryLock(fd)) process.exit(2);
    process.stdout.write('LOCKED\\n');
    setInterval(() => {}, 10_000);
  `;
  const holder = spawn(process.execPath, ['--input-type=module', '-e', holderScript], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => { if (holder.exitCode === null) holder.kill('SIGKILL'); });
  const [ready] = await once(holder.stdout!, 'data') as [Buffer];
  assert.equal(ready.toString().trim(), 'LOCKED');

  const probeFd = openSync(lockPath, 'r+');
  try {
    assert.equal(platform.files.tryLock(probeFd), false, 'exclusive lock blocks second exclusive lock');
    assert.equal(platform.files.trySharedLock(probeFd), false, 'exclusive lock blocks shared lock');
  } finally {
    closeSync(probeFd);
  }

  holder.kill('SIGKILL');
  await once(holder, 'exit');

  const shared1 = openSync(lockPath, 'r+');
  const shared2 = openSync(lockPath, 'r+');
  try {
    assert.equal(platform.files.trySharedLock(shared1), true);
    assert.equal(platform.files.trySharedLock(shared2), true, 'shared locks coexist');
    platform.files.unlock(shared1);
    platform.files.unlock(shared2);
    assert.equal(platform.files.tryLock(shared1), true, 'exclusive lock succeeds after release');
    platform.files.unlock(shared1);
  } finally {
    closeSync(shared1);
    closeSync(shared2);
  }

  // Zero-gap 2-byte baton handoff under continuous tight-loop observation.
  const handoffPath = join(dir, 'handoff.lock');
  const observerOut = join(dir, 'observer.json');
  const stopFlag = join(dir, 'stop-observer');
  const handoff = platform.files.prepareLockHandoff(handoffPath);
  assert.ok(handoff, 'prepareLockHandoff acquires baton');

  const observerScript = `
    import { closeSync, existsSync, openSync, writeFileSync } from 'node:fs';
    import { platform } from ${JSON.stringify(coreEntryUrl)};
    let attempts = 0, wins = 0;
    process.stdout.write('READY\\n');
    while (!existsSync(${JSON.stringify(stopFlag)})) {
      attempts++;
      const fd = openSync(${JSON.stringify(handoffPath)}, 'r+');
      try {
        if (platform.files.tryLock(fd)) {
          wins++;
          platform.files.unlock(fd);
        }
      } finally { closeSync(fd); }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    }
    writeFileSync(${JSON.stringify(observerOut)}, JSON.stringify({ attempts, wins }));
  `;
  const observer = spawn(process.execPath, ['--input-type=module', '-e', observerScript], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => { if (observer.exitCode === null) observer.kill('SIGKILL'); });
  const [obsReady] = await once(observer.stdout!, 'data') as [Buffer];
  assert.equal(obsReady.toString().trim(), 'READY');

  const childScript = `
    import { platform } from ${JSON.stringify(coreEntryUrl)};
    const claimed = await platform.files.claimLockHandoff();
    process.stdout.write('CLAIMED\\n');
    setInterval(() => { void claimed; }, 10_000);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
    env: { ...process.env, ...handoff.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });

  await handoff.complete(child, 10_000);
  await delay(120);
  writeFileSync(stopFlag, 'stop');
  await once(observer, 'exit');

  const observed = JSON.parse(readFileSync(observerOut, 'utf8')) as { attempts: number; wins: number };
  assert.ok(observed.attempts >= 10, `expected tight-loop observations, got ${observed.attempts}`);
  assert.equal(observed.wins, 0, 'observer must never see an unlocked window during handoff');

  child.kill('SIGKILL');
  await once(child, 'exit');
  const afterFd = openSync(handoffPath, 'r+');
  try {
    assert.equal(platform.files.tryLock(afterFd), true, 'lock releases automatically when child dies');
    platform.files.unlock(afterFd);
  } finally {
    closeSync(afterFd);
  }
});

test('Windows files: syncFile, syncDirectory no-op, bounded replaceFile retry, publishExclusive, openNoFollow, releasePointer, and junctions', { skip: !isWindows && 'Windows only' }, async t => {
  const dir = makeWorkDir(t, 'aw-win-files-');

  // syncFile and syncDirectory.
  const fileA = join(dir, 'a.txt');
  writeFileSync(fileA, 'alpha');
  platform.files.syncFile(fileA);
  platform.files.syncDirectory(dir);

  // publishExclusive.
  const pubSrc = join(dir, 'pub-src.txt');
  const pubDst = join(dir, 'pub-dst.txt');
  writeFileSync(pubSrc, 'immutable');
  assert.equal(platform.files.publishExclusive(pubSrc, pubDst), 'published');
  assert.equal(platform.files.publishExclusive(pubSrc, pubDst), 'exists');
  assert.equal(readFileSync(pubDst, 'utf8'), 'immutable');

  // releasePointer read/write/replace/remove.
  assert.equal(platform.files.releasePointer.read(dir, 'current'), null);
  platform.files.releasePointer.write(dir, 'current', 'release-aaa');
  assert.equal(platform.files.releasePointer.read(dir, 'current'), 'release-aaa');
  platform.files.releasePointer.write(dir, 'current', 'release-bbb');
  assert.equal(platform.files.releasePointer.read(dir, 'current'), 'release-bbb');
  platform.files.releasePointer.write(dir, 'current', null);
  assert.equal(platform.files.releasePointer.read(dir, 'current'), null);

  // NTFS junction creation, read, openNoFollow rejection, and safe removal preserving target.
  const targetDir = join(dir, 'real-target');
  mkdirSync(targetDir);
  writeFileSync(join(targetDir, 'keep.txt'), 'keep-me');
  const junctionPath = join(dir, 'link-dir');
  platform.files.linkDirectory(targetDir, junctionPath);
  assert.equal(platform.paths.same(platform.files.readDirectoryLink(junctionPath)!, targetDir), true);
  assert.equal(readFileSync(join(junctionPath, 'keep.txt'), 'utf8'), 'keep-me');
  assert.throws(() => platform.files.openNoFollow(junctionPath), (err: NodeJS.ErrnoException) => err.code === 'ELOOP');
  platform.files.removeDirectoryLink(junctionPath);
  assert.equal(existsSync(junctionPath), false);
  assert.equal(readFileSync(join(targetDir, 'keep.txt'), 'utf8'), 'keep-me', 'removing junction must preserve target files');

  const regularFd = platform.files.openNoFollow(fileA);
  try { assert.equal(readFileSync(regularFd, 'utf8'), 'alpha'); } finally { closeSync(regularFd); }

  // replaceFile bounded retry when another process transiently holds target open.
  const target = join(dir, 'replace-target.txt');
  const next = join(dir, 'replace-next.txt');
  writeFileSync(target, 'old');
  writeFileSync(next, 'new');
  const lockerScript = `
    import { closeSync, openSync } from 'node:fs';
    const fd = openSync(${JSON.stringify(target)}, 'r+');
    process.stdout.write('HELD\\n');
    setTimeout(() => { closeSync(fd); process.exit(0); }, 180);
  `;
  const locker = spawn(process.execPath, ['--input-type=module', '-e', lockerScript], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => { if (locker.exitCode === null) locker.kill('SIGKILL'); });
  const [held] = await once(locker.stdout!, 'data') as [Buffer];
  assert.equal(held.toString().trim(), 'HELD');
  platform.files.replaceFile(next, target, { maxAttempts: 12, initialDelayMs: 25 });
  assert.equal(readFileSync(target, 'utf8'), 'new');
  await once(locker, 'exit');

  // replaceFile throws explicitly when lock outlives retry bound.
  const stuck = join(dir, 'replace-stuck.txt');
  writeFileSync(stuck, 'next-stuck');
  const stuckHolder = spawn(process.execPath, ['--input-type=module', '-e',
    `import { openSync } from 'node:fs'; openSync(${JSON.stringify(target)}, 'r+'); process.stdout.write('HELD\\n'); setInterval(() => {}, 10_000);`,
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => { if (stuckHolder.exitCode === null) stuckHolder.kill('SIGKILL'); });
  await once(stuckHolder.stdout!, 'data');
  assert.throws(() => platform.files.replaceFile(stuck, target, { maxAttempts: 3, initialDelayMs: 10 }));
  stuckHolder.kill('SIGKILL');
  await once(stuckHolder, 'exit');
});

test('Windows commands: PATHEXT lookup, npm .cmd shim unwrap to node.exe with special args, and generic .cmd launch', { skip: !isWindows && 'Windows only' }, t => {
  const dir = makeWorkDir(t, 'aw-win-cmd-');

  // Install a tiny local synthetic package via real `npm install -g --prefix` to get an authentic npm .cmd shim.
  const pkgDir = join(dir, 'pkg');
  const prefixDir = join(dir, 'prefix');
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: 'aw-echo-fixture',
    version: '1.0.0',
    bin: { 'aw-echo': './cli.mjs' },
  }));
  writeFileSync(join(pkgDir, 'cli.mjs'), '#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
  const npmCli = platform.commands.npmCliPath(process.execPath);
  const install = spawnSync(process.execPath, [npmCli, 'install', '-g', '--prefix', prefixDir, pkgDir], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  });
  assert.equal(install.status, 0, install.stderr || install.stdout);

  const env = platform.commands.childEnvironment(process.env, `${prefixDir};${process.env.PATH ?? ''}`);
  const found = platform.commands.findExecutable('aw-echo', env);
  assert.ok(found && found.toLowerCase().endsWith('aw-echo.cmd'), `expected aw-echo.cmd, got ${found}`);

  const trickyArgs = ['space arg', 'quote"inside', 'amp&pipe|lt<gt>', '%TEMP%', '日本語の引数'];
  const plan = platform.commands.planLaunch('aw-echo', trickyArgs, env);
  assert.ok(plan.executable.toLowerCase().endsWith('node.exe'), `expected direct node.exe unwrap, got ${plan.executable}`);
  const runShim = spawnSync(plan.executable, plan.args, { env, encoding: 'utf8', windowsHide: true });
  assert.equal(runShim.status, 0, runShim.stderr);
  assert.deepEqual(JSON.parse(runShim.stdout), trickyArgs);

  // Generic .cmd script via cmd.exe /d /s /c (keep arguments quoted inside batch so `&` is not re-parsed by echo).
  // Use ASCII arguments because cmd.exe's built-in `echo` writes in the OEM code page; Unicode preservation is verified above via node.exe shim unwrapping.
  const genericCmd = join(dir, 'echo-generic.cmd');
  writeFileSync(genericCmd, '@echo off\r\necho %1 %2 %3\r\n');
  const cmdPlan = platform.commands.planLaunch(genericCmd, ['hello world', 'a&b', 'plain-123'], env);
  assert.ok(cmdPlan.executable.toLowerCase().endsWith('cmd.exe'));
  assert.equal(cmdPlan.verbatimArgs, true);
  const runCmd = spawnSync(cmdPlan.executable, cmdPlan.args, {
    env, encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: cmdPlan.verbatimArgs,
  });
  assert.equal(runCmd.status, 0, runCmd.stderr);
  assert.ok(runCmd.stdout.includes('"hello world" "a&b" "plain-123"'), runCmd.stdout);
  assert.throws(() => platform.commands.planLaunch(genericCmd, ['bad"quote'], env));
  assert.throws(() => platform.commands.planLaunch(genericCmd, ['%TEMP%'], env));
});

test('Windows Job Objects: detached grandchildren stop with group/unit, graceful Named Event stop, and NtQueryInformationProcess', { skip: !isWindows && 'Windows only' }, async t => {
  const dir = makeWorkDir(t, 'aw-win-run-');

  // bootId & process identity.
  const b1 = platform.run.bootId();
  assert.ok(b1.length > 0);
  assert.equal(platform.run.bootId(), b1);
  const me = processIdentity(process.pid);
  assert.equal(sameProcess(me), true);
  assert.equal(platform.run.started(999_999_999), null);

  // processes() reads current process command line via NtQueryInformationProcess.
  const procs = platform.run.processes();
  const selfRow = procs.find(p => p.pid === process.pid);
  assert.ok(selfRow && selfRow.command.length > 0, 'current process command line must be readable');

  // 1) Non-unit agent group: spawns detached:true grandchild; forceStopGroup kills BOTH with zero survivors.
  const grandchildFile = join(dir, 'gc-group.json');
  const groupScript = `
    const { spawn } = require('node:child_process');
    const { writeFileSync } = require('node:fs');
    const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10_000)'], { detached: true, stdio: 'ignore', windowsHide: true });
    writeFileSync(${JSON.stringify(grandchildFile)}, JSON.stringify({ child: process.pid, grandchild: gc.pid }));
    setInterval(() => {}, 10_000);
  `;
  const child = platform.run.spawnDetached(process.execPath, ['-e', groupScript], { stdio: 'ignore' });
  assert.ok(child.pid);
  const handle = platform.run.groupHandle(child.pid);
  t.after(() => { try { platform.run.forceStopGroup(handle); } catch { /* Cleaned. */ } });

  await until(() => existsSync(grandchildFile), 'group child and detached grandchild started');
  const ids = JSON.parse(readFileSync(grandchildFile, 'utf8')) as { child: number; grandchild: number };
  assert.equal(platform.run.isGroupAlive(handle), true);
  assert.equal(isPidAlive(ids.grandchild), true);
  // Target did not register onShutdownSignal: requestGroupStop returns false so caller skips grace wait.
  assert.equal(platform.run.requestGroupStop(handle), false);

  const cmdProcs = platform.run.commandProcesses(child.pid, null);
  assert.ok(cmdProcs.some(p => p.pid === ids.grandchild), 'commandProcesses sees detached grandchild inside Job');

  assert.equal(platform.run.forceStopGroup(handle), true);
  await until(() => !platform.run.isGroupAlive(handle) && !isPidAlive(ids.grandchild), 'group and detached grandchild stopped');

  // 2) Shared Named Event graceful stop via requestGroupStop + onShutdownSignal.
  const gracefulReady = join(dir, 'graceful-ready');
  const gracefulScript = `
    import { writeFileSync } from 'node:fs';
    import { platform } from ${JSON.stringify(coreEntryUrl)};
    platform.run.onShutdownSignal(() => {
      writeFileSync(${JSON.stringify(join(dir, 'graceful-acked'))}, 'clean');
      process.exit(0);
    });
    writeFileSync(${JSON.stringify(gracefulReady)}, 'ready');
    setInterval(() => {}, 10_000);
  `;
  const gracefulChild = platform.run.spawnDetached(process.execPath, ['--input-type=module', '-e', gracefulScript], { stdio: 'ignore' });
  const gracefulHandle = platform.run.groupHandle(gracefulChild.pid!);
  t.after(() => { try { platform.run.forceStopGroup(gracefulHandle); } catch { /* Cleaned. */ } });
  const gracefulExit = once(gracefulChild, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
  await until(() => existsSync(gracefulReady), 'graceful child registered stop event');
  assert.equal(platform.run.requestGroupStop(gracefulHandle), true);
  const [exitCode] = await gracefulExit;
  assert.equal(exitCode, 0, 'graceful stop exits cleanly with code 0');
  assert.equal(readFileSync(join(dir, 'graceful-acked'), 'utf8'), 'clean');

  // 3) Unit Job: spawns detached grandchild; stopUnitOthers respects `ours` filter and kills unit + grandchild.
  const unitName = `aw-test-unit-${randomUUID().slice(0, 8)}`;
  const unitFile = join(dir, 'gc-unit.json');
  const unitScript = `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    import { platform } from ${JSON.stringify(coreEntryUrl)};
    const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10_000)'], { detached: true, stdio: 'ignore', windowsHide: true });
    writeFileSync(${JSON.stringify(unitFile)}, JSON.stringify({ pid: process.pid, grandchild: gc.pid, scope: platform.run.scope(process.pid) }));
    setInterval(() => {}, 10_000);
  `;
  const unitChild = platform.run.spawnDetached(process.execPath, ['--input-type=module', '-e', unitScript], { stdio: 'ignore' }, unitName);
  t.after(async () => {
    const sc = platform.run.scope(unitChild.pid!);
    if (sc) await platform.run.stopUnitOthers({ scope: sc, ours: () => true });
  });
  await until(() => existsSync(unitFile), 'unit child and grandchild started');
  const unitInfo = JSON.parse(readFileSync(unitFile, 'utf8')) as { pid: number; grandchild: number; scope: string | null };
  assert.ok(unitInfo.scope, 'unit process has non-null scope');
  assert.equal(platform.run.unitFromScope(unitInfo.scope), unitName);

  assert.equal(await platform.run.stopUnitOthers({ scope: unitInfo.scope, ours: name => name !== unitName }), false);
  assert.equal(isPidAlive(unitInfo.grandchild), true, 'non-matching unit filter leaves unit alive');

  assert.equal(await platform.run.stopUnitOthers({ scope: unitInfo.scope, ours: name => name === unitName }), true);
  await until(() => !isPidAlive(unitInfo.pid) && !isPidAlive(unitInfo.grandchild), 'unit and detached grandchild stopped');
});

test('Windows Task Scheduler register, observe, conflict detection, and unregister under standard user', { skip: !isWindows && 'Windows only' }, t => {
  const dir = makeWorkDir(t, 'aw-win-svc-');
  const name = `alpacawork-test-${randomUUID().slice(0, 8)}`;
  const def: ServiceDefinition = {
    name,
    executable: process.execPath,
    args: ['-e', 'setInterval(() => {}, 10_000)'],
    workingDirectory: dir,
    environment: {
      USERPROFILE: dir,
      SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
    },
  };
  t.after(() => {
    try { platform.service.stop(def); } catch { /* Best-effort. */ }
    try { platform.service.unregister(def); } catch { /* Best-effort. */ }
  });

  assert.equal(platform.service.observe(def).state, 'absent');
  assert.equal(platform.service.known(name), false);

  assert.equal(platform.service.register(def), true, 'standard user must register own LogonTrigger task');
  assert.equal(platform.service.known(name), true);
  const obs = platform.service.observe(def);
  if (obs.state !== 'matching') {
    const raw = spawnSync('schtasks.exe', ['/Query', '/TN', `${name}-${platform.user.owner()}`, '/XML'], { encoding: 'utf8', windowsHide: true });
    assert.deepEqual(obs, { state: 'matching', running: false, registrationStarts: false }, `Task XML:\n${raw.stdout}\n${raw.stderr}`);
  }
  assert.deepEqual(obs, { state: 'matching', running: false, registrationStarts: false });

  // Modified definition detects conflict.
  assert.equal(platform.service.observe({ ...def, args: ['-e', 'process.exit(0)'] }).state, 'conflict');

  assert.equal(platform.service.unregister(def), true);
  assert.equal(platform.service.known(name), false);
  assert.equal(platform.service.observe(def).state, 'absent');
});

test('Windows interactive Task Scheduler: headless zero visible windows, crash restart, graceful stop without restart, and detached Run survives', {
  skip: !isInteractiveTaskTest && 'requires interactive Windows session (ALPACAWORK_WIN_INTERACTIVE_TASK_TEST=1)',
  timeout: 60_000,
}, async t => {
  const dir = makeWorkDir(t, 'aw-win-svc-live-');
  const name = `alpacawork-live-${randomUUID().slice(0, 8)}`;
  const unitName = `aw-survive-${randomUUID().slice(0, 8)}`;
  const bootCountFile = join(dir, 'boot-count.txt');
  const stateFile = join(dir, 'serve-state.json');
  const cleanExitFile = join(dir, 'serve-clean-exit');
  const detachedFile = join(dir, 'detached-run.json');
  const fakeRun = join(dir, 'fake-run.mjs');
  const fakeServe = join(dir, 'fake-serve.mjs');
  const errorFile = join(dir, 'fake-serve-error.txt');

  writeFileSync(fakeRun, `
    import { writeFileSync } from 'node:fs';
    import { platform } from ${JSON.stringify(coreEntryUrl)};
    writeFileSync(${JSON.stringify(detachedFile)}, JSON.stringify({
      pid: process.pid,
      scope: platform.run.scope(process.pid),
      trapped: process.env.ALPACAWORK_WIN_UNIT_TRAPPED ?? null,
    }));
    setInterval(() => {}, 60_000);
  `);

  writeFileSync(fakeServe, `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    import { platform } from ${JSON.stringify(coreEntryUrl)};
    process.on('uncaughtException', err => {
      writeFileSync(${JSON.stringify(errorFile)}, String(err?.stack ?? err));
      process.exit(1);
    });
    const prev = existsSync(${JSON.stringify(bootCountFile)}) ? Number(readFileSync(${JSON.stringify(bootCountFile)}, 'utf8').trim()) : 0;
    const bootCount = prev + 1;
    writeFileSync(${JSON.stringify(bootCountFile)}, String(bootCount));
    // Exit non-zero on first launch to verify automatic restart on crash (Item I).
    if (bootCount === 1) process.exit(42);

    const runChild = platform.run.spawnDetached(
      process.execPath,
      [${JSON.stringify(fakeRun)}],
      { stdio: 'ignore' },
      ${JSON.stringify(unitName)},
    );
    runChild.unref();
    platform.run.onShutdownSignal(() => {
      writeFileSync(${JSON.stringify(cleanExitFile)}, 'graceful');
      process.exit(0);
    });
    writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify({
      pid: process.pid,
      launcherPid: process.ppid,
      runPid: runChild.pid,
      bootCount,
    }));
    setInterval(() => {}, 60_000);
  `);

  const def: ServiceDefinition = {
    name,
    executable: process.execPath,
    args: [fakeServe],
    workingDirectory: dir,
    environment: {
      USERPROFILE: dir,
      SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
    },
  };

  let detachedScope: string | null = null;
  t.after(async () => {
    if (detachedScope) {
      try { await platform.run.stopUnitOthers({ scope: detachedScope, ours: () => true }); } catch { /* Cleaned. */ }
    }
    try { platform.service.stop(def); } catch { /* Cleaned. */ }
    try { platform.service.unregister(def); } catch { /* Cleaned. */ }
  });

  assert.equal(platform.service.register(def), true);
  assert.equal(platform.service.start(def), true);

  try {
    await until(() => existsSync(stateFile) && existsSync(detachedFile), 'interactive task restarted after crash and started detached run', 20_000);
  } catch (err) {
    const diag = {
      bootCount: existsSync(bootCountFile) ? readFileSync(bootCountFile, 'utf8') : null,
      stateExists: existsSync(stateFile),
      detachedExists: existsSync(detachedFile),
      errorText: existsSync(errorFile) ? readFileSync(errorFile, 'utf8') : null,
      observed: platform.service.observe(def),
    };
    throw new Error(`${err instanceof Error ? err.message : String(err)} | diag=${JSON.stringify(diag)}`);
  }
  await until(() => platform.service.observe(def).running, 'Task Scheduler reports State === Running', 10_000);

  const serveInfo = JSON.parse(readFileSync(stateFile, 'utf8')) as { pid: number; launcherPid: number; runPid: number; bootCount: number };
  const detachedInfo = JSON.parse(readFileSync(detachedFile, 'utf8')) as { pid: number; scope: string | null };
  detachedScope = detachedInfo.scope;

  // Verify non-zero crash (exit 42) restarted automatically (Item I).
  assert.equal(serveInfo.bootCount, 2, 'service launcher must restart automatically after non-zero exit');

  // Verify breakaway from service Job succeeded (Item G).
  assert.ok(detachedInfo.scope, `detached Run must break out of service Job and report a non-null scope: ${JSON.stringify(detachedInfo)}`);
  assert.equal(platform.run.unitFromScope(detachedInfo.scope), unitName);

  // Verify zero visible top-level windows belong to either the service process or its launcher (Item A).
  const winCountOut = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class WinEnum { public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam); [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid); public static int CountVisible(uint[] pids) { int count = 0; EnumWindows((h, l) => { if (IsWindowVisible(h)) { uint p; GetWindowThreadProcessId(h, out p); foreach (var target in pids) { if (p == target) { count++; break; } } } return true; }, IntPtr.Zero); return count; } }'; [WinEnum]::CountVisible(@([uint32]${serveInfo.pid}, [uint32]${serveInfo.launcherPid}))`,
  ], { encoding: 'utf8', windowsHide: true });
  assert.equal(winCountOut.status, 0, winCountOut.stderr);
  assert.equal(Number(winCountOut.stdout.trim()), 0, 'headless service and launcher must have zero visible top-level windows');

  // Stop service gracefully via shared Named Event; it must NOT restart, and detached Run MUST stay alive.
  assert.equal(platform.service.stop(def), true);
  assert.equal(platform.service.observe(def).running, false);
  assert.equal(readFileSync(cleanExitFile, 'utf8'), 'graceful', 'service stopped via graceful Named Event before /End');
  await delay(1_800);
  assert.equal(platform.service.observe(def).running, false, 'service must not restart after a requested stop');
  assert.equal(Number(readFileSync(bootCountFile, 'utf8').trim()), 2, 'boot count must not increment after requested stop');
  assert.equal(isPidAlive(detachedInfo.pid), true, 'detached Run must survive service stop');

  // Stop detached Run via unit scope and unregister task cleanly.
  assert.equal(await platform.run.stopUnitOthers({ scope: detachedInfo.scope, ours: u => u === unitName }), true);
  await until(() => !isPidAlive(detachedInfo.pid), 'detached Run stopped');
  assert.equal(platform.service.unregister(def), true);
  assert.equal(platform.service.known(name), false);
});
