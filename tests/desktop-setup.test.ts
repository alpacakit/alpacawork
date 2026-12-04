import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { assertServeAdmission } from '../apps/backend/test-dist/release/journal.js';
import { applyDeployArtifact } from '../apps/backend/test-dist/installation/deploy.js';
import { holdReleases } from '../apps/backend/test-dist/release/layout.js';
import type { InstallationResult } from '../apps/backend/test-dist/installation/public-setup.js';
import { publicSetupSuite } from './helpers/public-setup-fixture.ts';

const suite = publicSetupSuite();

test('packaged desktop setup resumes its initial server without changing a completed installation', {
  skip: process.platform !== 'linux' && 'runs a linux-x64-glibc fixture image',
}, async t => {
  const f = suite.publicFixture(t);
  const workspace = join(f.home, 'alpacawork');
  let portPreload: string | undefined;
  const run = (args: string[], extraEnv?: NodeJS.ProcessEnv) => {
    const out = spawnSync(process.execPath, [...(portPreload ? ['--import', portPreload] : []), join(suite.image, 'bin/backend.mjs'), ...args], {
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

  await f.reserveServicePort();
  portPreload = join(f.root, 'service-port.mjs');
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

  const interruptInitialization = join(f.root, 'interrupt-workspace-init.mjs');
  writeFileSync(interruptInitialization, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';
const link = fs.linkSync;
fs.linkSync = (source, dest) => {
  if (basename(dest) === 'alpacawork.sqlite' && basename(dirname(dest)) === '.alpacawork') {
    fs.readFileSync(join(dirname(dirname(dest)), 'config.yaml'));
    process.stderr.write('Configuration written before the first database publication\\n');
    process.kill(process.pid, 'SIGKILL');
  }
  return link(source, dest);
};
syncBuiltinESMExports();
`);
  const interrupted = run(['desktop', 'setup', '--lang', 'ja'], { NODE_OPTIONS: '--import=' + interruptInitialization });
  assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr);
  assert.match(interrupted.stderr, /Configuration written before the first database publication/);
  assert.equal(existsSync(join(workspace, '.alpacawork/alpacawork.sqlite')), false);
  status('new');
  assert.equal(existsSync(workspace), false);
  assert.equal(existsSync(join(f.home, '.config/alpacawork/installation.json')), false);

  // An unrelated incomplete workspace remains ineligible even after an approved initialization was interrupted.
  mkdirSync(join(workspace, '.alpacawork'), { recursive: true });
  const foreignConfig = join(workspace, 'config.yaml');
  writeFileSync(foreignConfig, '# Existing workspace data');
  const refusedStatus = run(['desktop', 'status']);
  assert.notEqual(refusedStatus.status, 0);
  assert.match(refusedStatus.stderr, /Incomplete workspace/);
  assert.match(setup(2).transcript, /Incomplete workspace/);
  assert.equal(readFileSync(foreignConfig, 'utf8'), '# Existing workspace data');
  assert.deepEqual(readdirSync(join(workspace, '.alpacawork')), []);
  rmSync(foreignConfig);
  rmSync(join(workspace, '.alpacawork'), { recursive: true });
  chmodSync(workspace, 0o750);

  const browserOpened = join(f.home, 'browser-opened');
  writeFileSync(join(f.bin, 'xdg-open'), '#!/bin/sh\ntouch "$HOME/browser-opened"\n', { mode: 0o700 });
  const pending = join(f.releases, 'setup-skills.json');
  const switchPath = join(f.releases, 'switch.json');
  const locator = join(workspace, '.alpacawork/release-location.json');
  const current = join(f.releases, 'current');
  const interrupt = join(f.root, 'interrupt-first-switch.mjs');
  writeFileSync(interrupt, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const rename = fs.renameSync;
fs.renameSync = (source, dest) => {
  if (dest === ${JSON.stringify(switchPath)}) throw new Error('Interrupted first switch journal publication');
  return rename(source, dest);
};
syncBuiltinESMExports();
`);
  assert.equal(setup(2, { NODE_OPTIONS: '--import=' + interrupt }).payload.installed, false);
  const setupLog = join(f.home, '.local/state/alpacawork/setup.log');
  assert.match(readFileSync(setupLog, 'utf8'), /Interrupted first switch journal publication/);
  const location = readFileSync(locator, 'utf8');
  assert.equal(JSON.parse(location).releases, f.releases);
  assert.equal(existsSync(switchPath), false);
  assert.equal(existsSync(current), false);
  assert.throws(() => assertServeAdmission(workspace), /Located switch journal is missing/);
  status('resume');

  const saved = f.journal();
  const receipt = f.receipt();
  assert.equal(saved.request.operationId, receipt.operationId);
  const refused = (reason: RegExp) => {
    const result = setup(2);
    assert.equal(result.payload.installed, false);
    assert.match(result.transcript, reason);
    assert.equal(f.receipt().operationId, receipt.operationId);
  };
  const otherRelease = { facts: { name: 'alpacawork', version: '99.0.0', edition: 'production' as const,
    source: 'a'.repeat(40), targets: ['linux-x64-glibc'] }, publish: async () => { throw new Error('Preview must not publish'); } };
  const request = { cwd: f.root, env: f.env };
  await assert.rejects(applyDeployArtifact({ ...request, yes: true }, otherRelease, () => {}),
    /Saved setup belongs to another selection\/package/);
  assert.deepEqual(f.journal(), saved);
  // These records are insufficient evidence of the original first switch.
  writeFileSync(locator, JSON.stringify({ releases: join(f.root, 'foreign-releases') }));
  refused(/no matching switch journal/);
  assert.equal(JSON.parse(readFileSync(locator, 'utf8')).releases, join(f.root, 'foreign-releases'));
  writeFileSync(locator, location);
  writeFileSync(pending, JSON.stringify({ ...saved, request: { ...saved.request, release: join(f.releases, 'different-release') } }));
  refused(/no matching switch journal/);
  assert.equal(f.journal().request.release, join(f.releases, 'different-release'));
  writeFileSync(pending, JSON.stringify(saved));
  writeFileSync(switchPath, '{corrupt');
  refused(/Unexpected token|Expected property name/);
  assert.equal(readFileSync(switchPath, 'utf8'), '{corrupt');
  rmSync(switchPath);
  symlinkSync(basename(saved.request.release), current);
  refused(/no matching switch journal/);
  assert.equal(readlinkSync(current), basename(saved.request.release));
  assert.equal(existsSync(switchPath), false);
  rmSync(current);

  const failStart = join(f.home, 'fail-start');
  writeFileSync(failStart, 'synthetic service startup failure');
  const failed = setup(2);
  assert.deepEqual(failed.payload, { installed: false, reason: 'setup_logged' });
  assert.match(failed.transcript, /setup\.log/);
  assert.match(readFileSync(join(f.home, '.local/state/alpacawork/setup.log'), 'utf8'), /Initial target did not become ready/);
  status('resume');
  const prior = f.journal();
  assert.deepEqual(prior, saved);
  assert.equal(JSON.parse(readFileSync(switchPath, 'utf8')).opId, saved.request.operationId);
  rmSync(failStart);

  const completed = setup(0, { DISPLAY: ':fixture', SSH_CONNECTION: undefined, SSH_CLIENT: undefined, SSH_TTY: undefined });
  assert(completed.payload.installed);
  await f.ready(completed);
  assert.equal(statSync(workspace).mode & 0o777, 0o750);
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
  const protectedFiles = [locator, switchPath, join(f.home, '.config/alpacawork/installation.json'),
    join(f.home, '.config/systemd/user/alpacawork.service'), join(f.home, '.agents/skills/.alpacawork/installed.json'),
    join(f.home, 'fake-manager/pid.json')];
  const snapshot = () => ({ files: protectedFiles.map(path => readFileSync(path)), current: readlinkSync(current) });
  const before = snapshot();
  status('installed');
  assert.deepEqual(f.journal(), prior, 'reading desktop status does not write');
  const preview = await applyDeployArtifact(request, otherRelease, () => {});
  assert.equal(preview.installed, false);
  assert.equal(preview.reason, 'confirmation_required');
  assert.equal(f.journal(), null);
  assert.deepEqual(snapshot(), before);
  assert.equal((await f.native('status', 'alpacawork.service')).status, 0);

  assert.equal((await f.native('stop', 'alpacawork.service')).status, 0);
  const stopped = snapshot();
  writeFileSync(pending, JSON.stringify({ ...prior, request: { ...prior.request, operationId: 'af75eeef-d7c5-4325-a350-0341e2fcefee' } }));
  assert.deepEqual(setup(2).payload, { installed: false, reason: 'already_installed' });
  assert.notEqual(f.journal().request.operationId, prior.request.operationId);
  writeFileSync(pending, JSON.stringify(prior));
  status('installed');
  assert.deepEqual(setup(2, { PATH: `/different/bin:${f.env.PATH}` }).payload, { installed: false, reason: 'already_installed' });
  assert.equal(f.journal(), null);
  assert.deepEqual(snapshot(), stopped);
  assert.equal((await f.native('status', 'alpacawork.service')).status, 3);
  const started = run(['start']);
  assert.equal(started.status, 0, started.stderr + started.stdout);
});
