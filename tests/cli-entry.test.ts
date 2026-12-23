import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

for (const app of ['cli', 'backend']) test(`the built ${app} runs through a symlink and import→main starts once`, t => {
  const root = mkdtempSync(join(tmpdir(), 'cli-entry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entry = resolve(`apps/${app}/dist/${app}.js`), link = join(root, 'alpacawork');
  symlinkSync(entry, link);
  const env = { ...process.env, HOME: root, XDG_CONFIG_HOME: root, ALPACAWORK_RUN_CLI: '', ALPACAWORK_SERVER: 'http://127.0.0.1:1' };
  const direct = spawnSync(link, ['--help'], { encoding: 'utf8', env, timeout: 10000 });
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(direct.stderr, '');
  const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `
    process.argv[1] = ${JSON.stringify(link)};
    const { main } = await import(${JSON.stringify(pathToFileURL(entry).href)});
    process.exitCode = await main(['--help']);
  `], { encoding: 'utf8', env, timeout: 10000 });
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stderr, '');
  assert.equal(imported.stdout, direct.stdout);
});

test('a reader that closes the pipe early, as `| head` does, ends the CLI without an exception', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cli-pipe-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: root, XDG_CONFIG_HOME: root, ALPACAWORK_RUN_CLI: '' };
  const child = spawn(process.execPath, [resolve('apps/cli/dist/cli.js'), '--help'],
    { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 });
  // Closed before the CLI has started, so its first write fails.
  child.stdout.destroy();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const [code] = await once(child, 'close');
  assert.equal(stderr, '');
  assert.equal(code, 0);
});

test('the packaged agent management command reaches the CLI inside and outside a Run, while the dedicated bridge keeps its entrance', t => {
  const root = mkdtempSync(join(tmpdir(), 'cli-agent-routing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['bin', 'apps/backend/dist/installation', 'apps/cli/dist', 'apps/agent-cli/dist'])
    mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const file of ['alpacawork.mjs', 'agent.mjs', 'launcher.mjs'])
    copyFileSync(resolve('apps/launcher', file), join(root, 'bin', file));
  writeFileSync(join(root, 'apps/backend/dist/host-target.js'),
    `export const hostTarget = () => 'linux-x64-glibc';`);
  writeFileSync(join(root, 'apps/backend/dist/package-version.js'),
    `export const readPackageVersion = () => ({version: 'synthetic', targets: ['linux-x64-glibc', 'darwin-arm64']});
export const LOCAL_MANAGEMENT_COMMANDS = ['setup', 'uninstall', 'telemetry', 'deploy', 'migrate', 'start', 'stop', 'restart', 'status'];
export const skipsRunCliRedirect = args => ['backend', 'skills', ...LOCAL_MANAGEMENT_COMMANDS].includes(args[0]);`);
  writeFileSync(join(root, 'apps/backend/dist/installation/local-cli.js'),
    `export const localCli = () => ({release: ${JSON.stringify(root)}});`);
  const cli = join(root, 'apps/cli/dist/cli.js');
  writeFileSync(cli, `#!${process.execPath}
import { fileURLToPath } from 'node:url';
export async function main(args) { console.log(JSON.stringify({entry: 'cli', args})); return 0; }
if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
`);
  chmodSync(cli, 0o700);
  writeFileSync(join(root, 'apps/agent-cli/dist/cli.js'),
    `console.log(JSON.stringify({entry: 'bridge', args: process.argv.slice(2)}));`);
  // A tools-only PATH makes even an accidental provider dispatch harmless.
  const tools = join(root, 'tools'); mkdirSync(tools); symlinkSync(process.execPath, join(tools, 'node'));
  const env = { ...process.env, HOME: root, XDG_CONFIG_HOME: root, PATH: tools };
  const args = ['agent', 'assign', '--help'];
  for (const runCli of ['', cli]) {
    const result = spawnSync(process.execPath, [join(root, 'bin/alpacawork.mjs'), ...args],
      { env: { ...env, ALPACAWORK_RUN_CLI: runCli }, encoding: 'utf8', timeout: 10_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { entry: 'cli', args });
  }
  const bridge = spawnSync(process.execPath, [join(root, 'bin/agent.mjs'), 'synthetic-adapter'],
    { env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(bridge.status, 0, bridge.stderr);
  assert.deepEqual(JSON.parse(bridge.stdout), { entry: 'bridge', args: ['synthetic-adapter'] });
});

test('launcher and cli-entry share the non-redirected command list; migrate runs in its own package without redirecting', t => {
  const root = mkdtempSync(join(tmpdir(), 'cli-entry-routing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // 1. Packaged launcher: `migrate` bypasses ALPACAWORK_RUN_CLI AND runs from its own package (not localCli's older release).
  const pkgRoot = join(root, 'pkg-0.2.0');
  const oldRelease = join(root, 'old-0.1.15');
  for (const folder of ['bin', 'apps/backend/dist/installation', 'apps/cli/dist'])
    mkdirSync(join(pkgRoot, folder), { recursive: true });
  for (const folder of ['apps/backend/dist', 'apps/cli/dist'])
    mkdirSync(join(oldRelease, folder), { recursive: true });

  writeFileSync(join(pkgRoot, 'package.json'), JSON.stringify({ name: 'alpacawork', version: '0.2.0', type: 'module' }));
  for (const file of ['alpacawork.mjs', 'launcher.mjs'])
    copyFileSync(resolve('apps/launcher', file), join(pkgRoot, 'bin', file));
  writeFileSync(join(pkgRoot, 'apps/backend/dist/host-target.js'),
    `export const hostTarget = () => 'linux-x64-glibc';`);
  const corePkgVersionUrl = pathToFileURL(resolve('packages/core/dist/package-version.js')).href;
  writeFileSync(join(pkgRoot, 'apps/backend/dist/package-version.js'),
    `export { LOCAL_MANAGEMENT_COMMANDS, NON_REDIRECTED_CLI_COMMANDS, skipsRunCliRedirect } from ${JSON.stringify(corePkgVersionUrl)};
export const readPackageVersion = () => ({ version: '0.2.0', targets: ['linux-x64-glibc', 'darwin-arm64'] });`);
  // Point localCli at oldRelease to prove `migrate` does NOT load the installed 0.1.15 release.
  writeFileSync(join(pkgRoot, 'apps/backend/dist/installation/local-cli.js'),
    `export const localCli = () => ({ release: ${JSON.stringify(oldRelease)} });`);
  writeFileSync(join(pkgRoot, 'apps/backend/dist/backend.js'),
    `export async function main(args) { console.log(JSON.stringify({ ranFrom: 'own-0.2.0-backend', args })); }`);
  writeFileSync(join(oldRelease, 'apps/backend/dist/backend.js'),
    `export async function main(args) { console.log(JSON.stringify({ ranFrom: 'old-0.1.15-backend', args })); }`);

  const runCliDir = join(root, 'run-cli-0.1.15');
  mkdirSync(join(runCliDir, 'apps/cli/dist'), { recursive: true });
  writeFileSync(join(runCliDir, 'package.json'), JSON.stringify({ name: 'alpacawork', version: '0.1.15', type: 'module' }));
  const fakeRunCli = join(runCliDir, 'apps/cli/dist/cli.js');
  writeFileSync(fakeRunCli, `#!${process.execPath}
export async function main(args = process.argv.slice(2)) {
  console.log(JSON.stringify({ redirectedTo: '0.1.15-run-cli', args }));
  return 0;
}
`);
  chmodSync(fakeRunCli, 0o700);

  const baseEnv = { ...process.env, HOME: root, XDG_CONFIG_HOME: root, ALPACAWORK_SERVER: 'http://127.0.0.1:1', ALPACAWORK_RUN_CLI: fakeRunCli };

  // `migrate` via launcher runs inside own 0.2.0 backend even when ALPACAWORK_RUN_CLI and localCli point at 0.1.15.
  const launcherMigrate = spawnSync(process.execPath, [join(pkgRoot, 'bin/alpacawork.mjs'), 'migrate', 'plan', '--workspace', '/tmp/ws'],
    { encoding: 'utf8', env: baseEnv, timeout: 10_000 });
  assert.equal(launcherMigrate.status, 0, launcherMigrate.stderr);
  assert.deepEqual(JSON.parse(launcherMigrate.stdout), { ranFrom: 'own-0.2.0-backend', args: ['--workspace', '/tmp/ws', 'migrate', 'plan'] });

  // Ordinary CLI command via launcher redirects to ALPACAWORK_RUN_CLI regardless of version difference.
  const launcherTask = spawnSync(process.execPath, [join(pkgRoot, 'bin/alpacawork.mjs'), 'task', 'list'],
    { encoding: 'utf8', env: baseEnv, timeout: 10_000 });
  assert.equal(launcherTask.status, 0, launcherTask.stderr);
  assert.deepEqual(JSON.parse(launcherTask.stdout), { redirectedTo: '0.1.15-run-cli', args: ['task', 'list'] });

  // 2. Built cli-entry follows the exact same non-redirected list.
  const cliEntry = resolve('apps/cli/dist/cli.js');
  const cliTask = spawnSync(process.execPath, [cliEntry, '--help'],
    { encoding: 'utf8', env: baseEnv, timeout: 10_000 });
  assert.equal(cliTask.status, 0, cliTask.stderr);
  assert.deepEqual(JSON.parse(cliTask.stdout), { redirectedTo: '0.1.15-run-cli', args: ['--help'] });

  const cliMigrate = spawnSync(process.execPath, [cliEntry, 'migrate', '--help'],
    { encoding: 'utf8', env: baseEnv, timeout: 10_000 });
  assert.ok(!cliMigrate.stdout.includes('redirectedTo'), 'cli-entry must not redirect listed commands like migrate');
});
