import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { platform } from './dist/index.js';

const exec = promisify(execFile);
const files = process.env.ALPACAWORK_WINDOWS_TEST_PACKAGES;
export const json = path => JSON.parse(readFileSync(path, 'utf8'));
export const fixture = version => json(join(files, `${version}.json`));

export async function check(read, label, timeout = 25_000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(150);
  }
  assert.fail('Timed out: ' + label);
}

export function installedFixture(root, pathEntries = []) {
  const home = join(root, 'home'), prefix = join(root, 'prefix');
  const config = join(home, '.config', 'alpacawork');
  const recordPath = join(config, 'installation.json'), services = join(config, 'services');
  const shim = join(prefix, 'alpacawork.cmd'), node = dirname(process.execPath);
  const cache = join(root, 'npm-cache');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:ALPACAWORK_|XDG_|NPM_CONFIG_|PATH$)/i.test(key)));
  Object.assign(env, platform.user.homeEnvironment(home), {
    PATH: [node, ...pathEntries, prefix, platform.commands.path(process.env)].join(';'),
    NPM_CONFIG_CACHE: cache,
    LOCALAPPDATA: join(home, 'AppData', 'Local'), APPDATA: join(home, 'AppData', 'Roaming'),
  });
  for (const path of [home, ...pathEntries, env.LOCALAPPDATA, env.APPDATA]) mkdirSync(path, { recursive: true });

  const install = async version => {
    console.log('npm install: extracting the Windows runtime closure');
    await exec(process.execPath, [platform.commands.npmCli(process.execPath), 'install', '-g', '--prefix', prefix,
      '--ignore-scripts', '--offline', '--no-audit', '--no-fund', join(files, fixture(version).file)],
    { env, cwd: root, windowsHide: true, timeout: 180_000 });
    assert(existsSync(shim));
  };

  // Exercise the shim npm installs, with the same windowless, piped invocation as the desktop app.
  const command = (args, extra = {}, timeout = 60_000) => {
    console.log('alpacawork', args.slice(0, 2).join(' '));
    assert(args.every(arg => !/[%!"\r\n]/.test(arg)));
    const line = '"' + [shim, ...args].map(arg => '"' + arg + '"').join(' ') + '"';
    return exec(process.env.ComSpec, ['/d', '/v:off', '/s', '/c', line], {
      cwd: root, env: { ...env, ...extra }, windowsHide: true, windowsVerbatimArguments: true, timeout,
    });
  };

  return { cache, command, env, install, node, recordPath, services };
}

export function installedConnection(workspace) {
  const connection = () => json(join(workspace, '.alpacawork', 'connection.json'));
  const identity = async () => {
    try {
      const res = await fetch(new URL('api/identity', connection().url), { signal: AbortSignal.timeout(1500) });
      return res.ok ? await res.json() : false;
    } catch { return false; }
  };
  return { connection, identity };
}
