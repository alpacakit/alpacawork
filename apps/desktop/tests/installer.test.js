import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { installationPath } from '@alpacawork/core/installation-path';
import { runInstaller } from '../electron/installer.js';
import { installerHost } from '../electron/installer-hosts.js';

const unixInstaller = fileURLToPath(new URL('../installers/unix.sh', import.meta.url));
const skip = installerHost.script !== 'unix.sh'; // scripts/testing/windows tests windows.ps1.
test('a stopped terminal installation is kept without installing another runtime', { skip }, async context => {
  const root = await mkdtemp(join(tmpdir(), 'alpacawork-desktop-installer-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const env = {
    HOME: root,
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    ALPACAWORK_SERVER: 'http://127.0.0.1:1',
    ALPACAWORK_DESKTOP_PACKAGE: join(root, 'test-package.tgz'),
    PATH: bin + ':/usr/bin:/bin',
  };
  const config = installationPath(env);
  const installation = JSON.stringify({ workspace: join(root, 'workspace'), nodeExecutable: process.execPath }) + '\n';
  await mkdir(dirname(config), { recursive: true });
  await writeFile(config, installation);
  await mkdir(bin);
  await writeFile(join(bin, 'curl'), '#!/bin/sh\nexit 97\n', { mode: 0o700 });

  const { stdout } = await promisify(execFile)('/bin/sh', [unixInstaller, 'en', config], { env });
  assert.equal(stdout, '');
  assert.equal(await readFile(config, 'utf8'), installation);
  await assert.rejects(stat(env.XDG_DATA_HOME), { code: 'ENOENT' });
});

test('a stopped installation this app made starts with its own Node after the app moves to a newer one', { skip }, async context => {
  const root = await mkdtemp(join(tmpdir(), 'alpacawork-desktop-installer-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const env = {
    HOME: root,
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    ALPACAWORK_DESKTOP_PACKAGE: join(root, 'test-package.tgz'),
    PATH: bin + ':/usr/bin:/bin',
  };
  const config = installationPath(env);
  const runtimes = join(env.XDG_DATA_HOME, 'alpacawork', 'desktop-node');
  const node = join(runtimes, 'node-v24.0.0-earlier');
  await mkdir(join(node, 'bin'), { recursive: true });
  await symlink(process.execPath, join(node, 'bin', 'node'));
  await writeFile(join(node, 'bin', 'alpacawork'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/calls"\n', { mode: 0o700 });
  await writeFile(join(node, '.package'), env.ALPACAWORK_DESKTOP_PACKAGE + '\n');
  await writeFile(join(node, '.setup-complete'), config + '\n');
  await mkdir(dirname(config), { recursive: true });
  await writeFile(config, JSON.stringify({ nodeExecutable: await realpath(process.execPath) }));
  await mkdir(bin);
  await writeFile(join(bin, 'curl'), '#!/bin/sh\nexit 97\n', { mode: 0o700 });

  const { stdout } = await promisify(execFile)('/bin/sh', [unixInstaller, 'en', config], { env });
  assert.equal(stdout, 'step setup\n');
  assert.equal(await readFile(join(root, 'calls'), 'utf8'), 'start\n');
  assert.deepEqual(await readdir(runtimes), ['node-v24.0.0-earlier']);
});

test('every installer downloads the same Node version', async () => {
  const scripts = await Promise.all(['unix.sh', 'windows.ps1'].map(name => readFile(new URL(`../installers/${name}`, import.meta.url), 'utf8')));
  const [unix, windows] = scripts.map(script => /^\$?version ?= ?'?(v[\d.]+)'?$/m.exec(script)[1]);
  assert.equal(windows, unix);
});

test('the app records installer diagnostics and delivers progress separately', { skip }, async context => {
  const root = await mkdtemp(join(tmpdir(), 'alpacawork-desktop-log-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const log = join(root, 'install.log');
  const record = join(root, 'installation.json');
  const steps = [];
  await writeFile(join(root, 'unix.sh'), 'printf "unexpected stdout\\nstep setup\\n"; printf "%s\\n" "$2" >&2');
  const result = await runInstaller(root, 'en', log, record, new AbortController().signal, step => steps.push(step));
  assert.equal(result, 'done');
  assert.deepEqual(steps, ['setup']);
  assert.equal(await readFile(log, 'utf8'), record + '\n');
});

function isRunning(pid) {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

test('Cancel also stops the commands the installer started', { skip }, async context => {
  const root = await mkdtemp(join(tmpdir(), 'alpacawork-desktop-cancel-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const record = join(root, 'installation.json');
  await writeFile(join(root, 'unix.sh'), 'sleep 60 & echo $! > "$2"; echo "step download"; wait');
  const cancel = new AbortController();
  const result = await runInstaller(root, 'en', join(root, 'install.log'), record, cancel.signal, () => cancel.abort());
  assert.equal(result, 'cancelled');
  const command = Number(await readFile(record, 'utf8'));
  // A stopped command keeps its PID until the OS collects it.
  for (const deadline = Date.now() + 10_000; isRunning(command); await setTimeout(20)) assert(Date.now() < deadline);
});
