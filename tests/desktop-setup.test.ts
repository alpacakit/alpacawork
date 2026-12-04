import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { holdReleases } from '../apps/backend/test-dist/release/layout.js';
import type { InstallationResult } from '../apps/backend/test-dist/installation/public-setup.js';
import { publicSetupSuite } from './helpers/public-setup-fixture.ts';

const suite = publicSetupSuite();

test('packaged desktop setup resumes its initial server without changing a completed installation', {
  skip: process.platform !== 'linux' && 'runs a linux-x64-glibc fixture image',
}, async t => {
  const f = suite.publicFixture(t);
  const workspace = join(f.home, 'alpacawork');
  const run = (args: string[], extraEnv?: NodeJS.ProcessEnv) => {
    const out = spawnSync(process.execPath, [join(suite.image, 'bin/backend.mjs'), ...args], {
      cwd: f.root, env: { ...f.env, ALPACAWORK_WORKSPACE: workspace, ...extraEnv },
      encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.ifError(out.error);
    return out;
  };
  const status = (expected: string) => {
    const out = run(['desktop', 'status']);
    assert.equal(out.status, 0, out.stderr);
    assert.deepEqual(JSON.parse(out.stdout), { status: expected });
    assert.equal(out.stderr, '');
  };
  const setup = (expectedExit: number, extraEnv?: NodeJS.ProcessEnv) => {
    const out = run(['desktop', 'setup', '--lang', 'ja'], extraEnv);
    assert.equal(out.status, expectedExit, out.stderr + out.stdout);
    assert.equal(out.stdout.trimEnd().split('\n').length, 1, out.stdout);
    return { status: out.status, transcript: out.stderr, payload: JSON.parse(out.stdout) as InstallationResult };
  };

  status('new');
  assert.deepEqual(readdirSync(f.home), []);
  const forbidden = setup(2, { ALPACAWORK_RUN_TOKEN: '' });
  assert.equal(forbidden.payload.installed, false);
  assert.match(forbidden.transcript, /not from an agent Run/);
  assert.deepEqual(readdirSync(f.home), []);

  mkdirSync(f.releases, { recursive: true });
  const unlock = holdReleases(f.releases);
  try {
    const busy = setup(2);
    assert.equal(busy.payload.installed, false);
    assert.match(busy.transcript, /Another release operation is running/);
    assert.deepEqual(readdirSync(f.releases), ['.release.lock']);
    assert.equal(existsSync(workspace), false);
  } finally { unlock(); }

  const skill = join(f.home, '.agents/skills/alpacawork/SKILL.md');
  mkdirSync(join(f.home, '.agents/skills/alpacawork'), { recursive: true });
  writeFileSync(skill, 'Manually installed skill');
  assert.deepEqual(setup(2).payload, { installed: false, reason: 'existing_skills' });
  assert.equal(readFileSync(skill, 'utf8'), 'Manually installed skill');
  assert.equal(existsSync(workspace), false);
  rmSync(join(f.home, '.agents/skills/alpacawork'), { recursive: true });

  const browserOpened = join(f.home, 'browser-opened');
  writeFileSync(join(f.bin, 'xdg-open'), '#!/bin/sh\ntouch "$HOME/browser-opened"\n', { mode: 0o700 });
  const failStart = join(f.home, 'fail-start');
  writeFileSync(failStart, 'synthetic service startup failure');
  const failed = setup(2);
  assert.deepEqual(failed.payload, { installed: false, reason: 'setup_logged' });
  assert.match(failed.transcript, /setup\.log/);
  assert.match(readFileSync(join(f.home, '.local/state/alpacawork/setup.log'), 'utf8'), /Initial target did not become ready/);
  status('resume');
  const prior = f.journal();
  assert(prior);
  rmSync(failStart);

  const completed = setup(0, { DISPLAY: ':fixture', SSH_CONNECTION: undefined, SSH_CLIENT: undefined, SSH_TTY: undefined });
  assert(completed.payload.installed);
  await f.ready(completed);
  assert.equal(f.receipt().operationId, prior.request.operationId);
  assert.equal(existsSync(browserOpened), false);
  const settings = JSON.parse(readFileSync(join(workspace, '.alpacawork/personal-settings.json'), 'utf8'));
  assert.equal(settings.value.language, 'ja');
  assert.equal(settings.value['ai.language'], 'ja');
  const url = run(['workspace', 'url']);
  assert.equal(url.status, 0, url.stderr);
  assert.equal(JSON.parse(url.stdout).localUrl, completed.payload.url);
  // The bundled Node directory remains on the service PATH across server updates.
  const runtime = join(f.root, 'bundled-node');
  mkdirSync(runtime);
  symlinkSync(process.execPath, join(runtime, 'node'));
  const launcher = join(runtime, 'alpacawork');
  copyFileSync(new URL('../apps/desktop/src-tauri/src/run-cli.sh', import.meta.url), launcher);
  chmodSync(launcher, 0o755);
  const activeRelease = join(f.releases, 'current');
  assert.equal(existsSync(join(activeRelease, 'bin/alpacawork')), false);
  const cli = spawnSync('alpacawork', ['--server', completed.payload.url!, 'task', 'list'], {
    cwd: f.root, env: { ...f.env, ALPACAWORK_WORKSPACE: workspace,
      PATH: `${runtime}:/usr/bin:/bin`, ALPACAWORK_RUN_CLI: join(activeRelease, 'apps/cli/dist/cli.js') },
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(cli.status, 0, cli.stderr + cli.stdout);
  assert.doesNotThrow(() => JSON.parse(cli.stdout));
  const pending = join(f.releases, 'setup-skills.json');
  const switchPath = join(f.releases, 'switch.json');
  const recordedSwitch = JSON.parse(readFileSync(switchPath, 'utf8'));
  // Restore the checkpoint immediately before commit, with the originally ready service now stopped.
  assert.equal((await f.native('stop', 'alpacawork.service')).status, 0);
  writeFileSync(switchPath, JSON.stringify({ ...recordedSwitch, phase: 'target_ready', ready: undefined }));
  writeFileSync(pending, JSON.stringify(prior));
  status('resume');
  await f.ready(setup(0));
  assert.equal(JSON.parse(readFileSync(switchPath, 'utf8')).opId, recordedSwitch.opId);

  // A setup request file may still be present when the initial switch already committed.
  writeFileSync(pending, JSON.stringify(prior));
  const protectedFiles = [pending, switchPath, join(f.home, '.config/alpacawork/installation.json'),
    join(f.home, '.config/systemd/user/alpacawork.service'), join(f.home, '.agents/skills/.alpacawork/installed.json'),
    join(f.home, 'fake-manager/pid.json')];
  const snapshot = () => protectedFiles.map(path => readFileSync(path));
  const before = snapshot();
  status('installed');
  assert.deepEqual(setup(2, { PATH: `/different/bin:${f.env.PATH}` }).payload, { installed: false, reason: 'already_installed' });
  assert.deepEqual(snapshot(), before);
  assert.equal((await f.native('status', 'alpacawork.service')).status, 0);

  assert.equal((await f.native('stop', 'alpacawork.service')).status, 0);
  status('installed');
  assert.deepEqual(setup(2).payload, { installed: false, reason: 'already_installed' });
  assert.deepEqual(snapshot(), before);
  assert.equal((await f.native('status', 'alpacawork.service')).status, 3);
  const started = run(['start']);
  assert.equal(started.status, 0, started.stderr + started.stdout);
});
