const fs = require('node:fs');
const path = require('node:path');
const { fork, spawnSync, execFileSync } = require('node:child_process');
const koffi = require('koffi');
const { api, check, lock, openLockFile, unlock } = require('./win32.cjs');

function log(test, data) {
  console.log(JSON.stringify({ test, pid: process.pid, ...data }));
}

function failure(error) {
  return { message: error.message, code: error.code, errno: error.errno, win32: error.win32 };
}

function attempt(test, operation) {
  try {
    log(test, { ok: true, result: operation() });
  } catch (error) {
    log(test, { ok: false, ...failure(error) });
  }
}

function fdHandle(file, method) {
  const fd = fs.openSync(file, 'r+');
  try {
    const resolve = method === 'ucrt'
      ? koffi.load('ucrtbase.dll').func('intptr_t _get_osfhandle(int)')
      : koffi.load(process.execPath).func('intptr_t uv_get_osfhandle(int)');
    log('6.fd.open', { fd, method });
    const handle = check(resolve(fd), method);
    const output = Buffer.alloc(8192);
    const length = check(api.filePath(handle, output, output.length / 2, 0), 'GetFinalPathNameByHandleW');
    const resolved = output.toString('utf16le', 0, length * 2);
    const matches = resolved.endsWith(file);
    const result = lock(handle, true);
    log('6.fd.handle', { fd, method, handle: String(handle), resolved, matches, ...result });
    if (!matches || !result.acquired) throw new Error('Node handle was not verified');
    return fd;
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

function servePeer(mode, file, option) {
  if (mode === 'fd') {
    const fd = fdHandle(file, option);
    process.send({ ready: true, pid: process.pid, method: option });
    process.on('message', () => {
      fs.closeSync(fd);
      process.disconnect();
    });
    return;
  }
  if (mode === 'file') {
    const fd = option === 'node' ? fs.openSync(file, 'r') : null;
    // FILE_SHARE_READ | FILE_SHARE_WRITE, deliberately omitting FILE_SHARE_DELETE.
    const handle = fd === null ? openLockFile(file, 3) : null;
    process.send({ ready: true, pid: process.pid, implementation: option });
    process.on('message', () => {
      const original = fd === null ? undefined : fs.readFileSync(fd, 'utf8');
      if (fd !== null) fs.closeSync(fd);
      if (handle !== null) check(api.close(handle), 'CloseHandle');
      process.send({ original });
      process.disconnect();
    });
    return;
  }
  const handle = openLockFile(file);
  const result = lock(handle, option === 'exclusive');
  process.send({ ...result, pid: process.pid, kind: option });
  if (mode === 'peek' || !result.acquired) {
    if (result.acquired) unlock(handle);
    check(api.close(handle), 'CloseHandle');
    process.disconnect();
  }
  if (mode === 'hold' && result.acquired) {
    process.on('disconnect', () => check(api.close(handle), 'CloseHandle'));
  }
}

function waitFor(child, event) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error(`Timed out waiting for ${event}`)), 8_000);
    const receive = (...args) => finish(null, args);
    const errorHandler = error => finish(error);
    const exited = (code, signal) => finish(new Error(`Peer exited before ${event}: code=${code} signal=${signal}`));
    function finish(error, args) {
      clearTimeout(timeout);
      child.off(event, receive);
      child.off('error', errorHandler);
      if (event !== 'exit') child.off('exit', exited);
      if (error) reject(error);
      else resolve(args);
    }
    child.once(event, receive);
    child.once('error', errorHandler);
    if (event !== 'exit') child.once('exit', exited);
  });
}

async function withPeer(mode, file, option, inspect) {
  const child = fork(__filename, ['peer', mode, file, option], {
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    windowsHide: true,
  });
  const exit = waitFor(child, 'exit');
  exit.catch(() => {});
  try {
    const [ready] = await waitFor(child, 'message');
    await inspect(ready, child, exit);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exit;
  }
}

async function peek(file, kind, label) {
  await withPeer('peek', file, kind, async (ready, child, exit) => {
    await exit;
    log(label, ready);
  });
}

async function locks(dir) {
  const file = path.join(dir, 'byte-lock');
  fs.writeFileSync(file, 'x');
  for (const held of ['exclusive', 'shared']) {
    try {
      await withPeer('hold', file, held, async (ready, child, exit) => {
        log(`6.${held}.holder`, ready);
        if (!ready.acquired) throw new Error('Holder could not lock the byte');
        await peek(file, 'exclusive', `6.${held}.vs-exclusive`);
        await peek(file, 'shared', `6.${held}.vs-shared`);
        if (!child.kill('SIGKILL')) throw new Error('Failed to force-terminate the owner');
        log(`6.${held}.terminated`, { ownerPid: ready.pid, exit: await exit });
        await peek(file, 'exclusive', `6.${held}.after-kill`);
      });
    } catch (error) {
      log(`6.${held}.failure`, failure(error));
    }
  }
  for (const method of ['ucrt', 'libuv']) {
    try {
      await withPeer('fd', file, method, async (ready, child, exit) => {
        log('6.fd.ready', ready);
        await peek(file, 'exclusive', `6.fd.${method}.conflict`);
        child.send('close');
        await exit;
        await peek(file, 'exclusive', `6.fd.${method}.after-close`);
      });
    } catch (error) {
      log('6.fd.failure', { method, ...failure(error) });
    }
  }
}

function links(dir) {
  const first = path.join(dir, 'first');
  const second = path.join(dir, 'second');
  const current = path.join(dir, 'current');
  const next = path.join(dir, 'next');
  fs.mkdirSync(first);
  fs.mkdirSync(second);
  fs.writeFileSync(path.join(first, 'version'), 'old');
  fs.writeFileSync(path.join(second, 'version'), 'new');
  attempt('7.junction', () => {
    fs.symlinkSync(first, current, 'junction');
    fs.symlinkSync(second, next, 'junction');
    return { current: fs.readlinkSync(current), next: fs.readlinkSync(next) };
  });
  attempt('7.dir-symlink', () => {
    const link = path.join(dir, 'symlink');
    fs.symlinkSync(first, link, 'dir');
    return { link: fs.readlinkSync(link), marker: fs.readFileSync(path.join(link, 'version'), 'utf8') };
  });
  attempt('7.junction-overwrite', () => {
    fs.renameSync(next, current);
    return fs.readFileSync(path.join(current, 'version'), 'utf8');
  });
  if (fs.existsSync(current)) log('7.current-after', { marker: fs.readFileSync(path.join(current, 'version'), 'utf8') });
  attempt('8.directory.open', () => {
    const fd = fs.openSync(first, 'r');
    try {
      attempt('8.directory.fsync', () => {
        fs.fsyncSync(fd);
        return 'flushed';
      });
    } finally {
      fs.closeSync(fd);
    }
    return 'opened';
  });
}

async function replacement(dir) {
  for (const implementation of ['node', 'without-share-delete']) {
    const target = path.join(dir, `target-${implementation}`);
    const source = path.join(dir, `source-${implementation}`);
    fs.writeFileSync(target, 'old');
    fs.writeFileSync(source, 'new');
    try {
      await withPeer('file', target, implementation, async (ready, child, exit) => {
        log('8.replace.holder', ready);
        attempt(`8.replace.${implementation}`, () => fs.renameSync(source, target));
        log('8.replace.path', { implementation, content: fs.readFileSync(target, 'utf8'), sourceExists: fs.existsSync(source) });
        const response = waitFor(child, 'message');
        child.send('close');
        const [result] = await response;
        await exit;
        log('8.replace.closed', { implementation, ...result });
      });
    } catch (error) {
      log('8.replace.failure', { implementation, ...failure(error) });
    }
    if (fs.existsSync(source)) attempt(`8.replace.${implementation}.after-close`, () => {
      fs.renameSync(source, target);
      return fs.readFileSync(target, 'utf8');
    });
  }
}

function npmBins(dir) {
  const pkg = path.join(dir, 'package fixture');
  const prefix = path.join(dir, 'prefix with spaces');
  fs.mkdirSync(pkg);
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: 'alpaca-spike-bin-fixture',
    version: '1.0.0',
    bin: { 'spike-js': 'js.cjs', 'spike-sh': 'shell.sh' },
  }));
  fs.writeFileSync(path.join(pkg, 'js.cjs'), '#!/usr/bin/env node\nconsole.log("DIRECT_JS_OK", ...process.argv.slice(2));\n');
  fs.writeFileSync(path.join(pkg, 'shell.sh'), '#!/bin/sh\nprintf "%s\\n" SHELL_OK\n');

  const npm = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const installed = spawnSync(process.execPath, [npm, 'install', '-g', '--prefix', prefix,
    '--offline', '--no-audit', '--no-fund', '--ignore-scripts', pkg], {
    encoding: 'utf8', timeout: 20_000,
  });
  log('9.npm', { status: installed.status, stdout: installed.stdout, stderr: installed.stderr, error: installed.error?.message });
  if (installed.status !== 0) return;

  for (const bin of ['spike-js', 'spike-sh']) {
    const cmd = fs.readFileSync(path.join(prefix, `${bin}.cmd`), 'utf8');
    console.log(`BEGIN 9.${bin}.cmd`);
    process.stdout.write(cmd);
    console.log(`${cmd.endsWith('\n') ? '' : '\n'}END 9.${bin}.cmd`);
    const match = cmd.match(/"%dp0%[\\/](node_modules[\\/][^"\r\n]+)"/i);
    if (!match) {
      log('9.target', { bin, found: false });
      continue;
    }
    const target = path.resolve(prefix, match[1]);
    const direct = spawnSync(process.execPath, [target, 'argument with spaces'], { encoding: 'utf8', timeout: 10_000 });
    log('9.target', {
      bin, found: true, target, shebang: fs.readFileSync(target, 'utf8').split('\n', 1)[0],
      status: direct.status, stdout: direct.stdout, stderr: direct.stderr,
    });
  }
}

async function main(dir) {
  const identity = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).trim();
  log('1.node', { identity, version: process.version, platform: process.platform, arch: process.arch });
  await locks(dir);
  links(dir);
  await replacement(dir);
  attempt('9.commands', () => npmBins(dir));
}

const [command, ...args] = process.argv.slice(2);
if (command === 'peer') {
  try {
    servePeer(...args);
  } catch (error) {
    log('peer.failure', { mode: args[0], option: args[2], ...failure(error) });
    process.exitCode = 1;
    process.disconnect();
  }
} else {
  main(args[0]).catch(error => {
    console.error(error.stack);
    process.exitCode = 1;
  });
}
