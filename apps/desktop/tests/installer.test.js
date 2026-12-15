import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { installationPath } from '@alpacawork/core/installation-path';

const unixInstaller = fileURLToPath(new URL('../installers/unix.sh', import.meta.url));
const supported = (process.platform === 'linux' && process.arch === 'x64') ||
  (process.platform === 'darwin' && process.arch === 'arm64');

test('a stopped terminal installation is kept without installing another runtime', { skip: !supported }, async context => {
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

  const { stdout } = await promisify(execFile)('/bin/sh', [unixInstaller, 'en', join(root, 'installer.log'), config], { env });
  assert.equal(stdout, '');
  assert.equal(await readFile(config, 'utf8'), installation);
  await assert.rejects(stat(env.XDG_DATA_HOME), { code: 'ENOENT' });
});
