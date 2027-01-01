import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { platform } from './dist/index.js';
import { runInstaller } from './installer.js';
import { check, fixture, installedConnection, installedFixture, json } from './installed-fixture.mjs';

test('the desktop installer sets up a server, resumes after Cancel and starts a stopped server', async t => {
  const root = mkdtempSync(join(process.env.ALPACAWORK_WINDOWS_TEST_ROOT, 'desktop-app-'));
  const { env, recordPath } = installedFixture(root);
  env.ALPACAWORK_DESKTOP_PACKAGE = join(process.env.ALPACAWORK_WINDOWS_TEST_PACKAGES, fixture('0.0.1').file);
  // The app passes its own environment to the installer.
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, env);

  const log = join(root, 'install.log');
  const install = async (signal = new AbortController().signal, onStep = () => {}) => {
    const steps = [];
    const outcome = await runInstaller(join(import.meta.dirname, 'windows.ps1'), 'ja', log, recordPath, signal,
      step => { steps.push(step); onStep(step); });
    return { outcome, steps };
  };
  const nodes = join(env.USERPROFILE, '.local', 'share', 'alpacawork', 'desktop-node');
  const alpacawork = async (...args) => {
    const plan = platform.commands.plan(join(dirname(json(recordPath).nodeExecutable), 'alpacawork.cmd'), args, env);
    await promisify(execFile)(plan.command, plan.args, { ...plan, cwd: root, timeout: 60_000 });
  };
  let installed = false;
  try {
    // An installation made from a terminal is left alone.
    mkdirSync(dirname(recordPath), { recursive: true });
    const terminal = JSON.stringify({ workspace: join(root, 'workspace'), nodeExecutable: process.execPath });
    writeFileSync(recordPath, terminal);
    assert.deepEqual(await install(), { outcome: 'done', steps: [] });
    assert.equal(readFileSync(recordPath, 'utf8'), terminal);
    assert(!existsSync(nodes));
    rmSync(recordPath);

    const cancel = new AbortController();
    assert.deepEqual(await install(cancel.signal, step => { if (step === 'install') cancel.abort(); }),
      { outcome: 'cancelled', steps: ['download', 'install'] });
    await check(() => !platform.run.processes().some(({ command }) => command.includes(nodes)), 'Cancel stopped npm');
    assert(!existsSync(recordPath));

    assert.deepEqual(await install(), { outcome: 'done', steps: ['install', 'setup'] });
    installed = true;
    const { workspace } = json(recordPath);
    const { identity } = installedConnection(workspace);
    assert.equal((await check(identity, 'server after setup')).root, workspace);

    await alpacawork('stop');
    await check(async () => !(await identity()), 'server stopped');
    assert.deepEqual(await install(), { outcome: 'done', steps: ['setup'] });
    await check(identity, 'server started again');
  } catch (error) {
    if (existsSync(log)) t.diagnostic(readFileSync(log, 'utf8').slice(-16000));
    throw error;
  } finally {
    if (installed) {
      await alpacawork('stop').catch(() => {});
      await alpacawork('uninstall', '--yes');
    }
  }
});
