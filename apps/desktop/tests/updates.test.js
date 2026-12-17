import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { createDesktopUpdates } from '../electron/updates.js';
import { createUpdaterStore } from '../electron/updater-store.js';
import { createWindowStateStore } from '../electron/window-state.js';

function desktop(t, platform, { packaged = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'desktop-updates-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const store = createUpdaterStore(root);
  const windowStore = createWindowStateStore(root);
  const scenario = {
    target: '0.2.1',
    installedInApplications: true,
    idleTime: 0,
    leaveStatus: 'safe',
    now: 0,
    context: {},
    downloads: 0,
    nativeStages: 0,
    nativeRestarts: 0,
    quits: 0,
    installs: [],
    errors: [],
    opened: [],
    published: [],
    checks: 0,
    confirmations: 0,
    allowLeave: true,
    windowStore,
  };
  const power = new EventEmitter();
  power.getSystemIdleTime = () => scenario.idleTime;
  const updater = new EventEmitter();
  updater.checkForUpdates = async () => {
    scenario.checks++;
    if (scenario.checkError) throw scenario.checkError;
    return { isUpdateAvailable: scenario.target !== null, updateInfo: { version: scenario.target } };
  };
  updater.downloadUpdate = async () => {
    scenario.downloads++;
    assert.equal(updater.autoDownload, false);
    assert.equal(updater.autoInstallOnAppQuit, false);
    if (scenario.downloadError) throw scenario.downloadError;
  };
  updater.install = (silent, relaunch) => {
    scenario.installs.push({ silent, relaunch });
    return true;
  };
  const nativeUpdater = new EventEmitter();
  nativeUpdater.checkForUpdates = () => {
    scenario.nativeStages++;
    if (scenario.stageError) {
      nativeUpdater.emit('error', scenario.stageError);
    } else {
      nativeUpdater.emit('update-downloaded');
    }
  };
  nativeUpdater.quitAndInstall = () => {
    scenario.nativeRestarts++;
    if (scenario.restartError) nativeUpdater.emit('error', scenario.restartError);
  };
  const update = createDesktopUpdates({
    app: {
      getVersion: () => '0.2.0',
      isInApplicationsFolder: () => scenario.installedInApplications,
      quit: () => scenario.quits++,
    },
    platform,
    powerMonitor: power,
    updater: packaged ? updater : null,
    nativeUpdater,
    store,
    restartContext: () => scenario.context,
    readSafety: () => scenario.leaveStatus,
    confirmLeave: action => {
      scenario.confirmations++;
      if (scenario.allowLeave) return action();
    },
    saveWindow: backgroundRestore => {
      const state = { bounds: { x: 10, y: 20, width: 1280, height: 800 }, minimized: false,
        url: 'https://workspace.example.invalid', backgroundRestore };
      windowStore.save(state);
      return () => windowStore.save({ ...state, backgroundRestore: false });
    },
    openExternal: url => scenario.opened.push(url),
    publish: state => scenario.published.push(state),
    fault: error => scenario.errors.push(error),
    now: () => scenario.now,
  });
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  t.after(update.start());
  return { update, power, updater, scenario, store };
}

test('startup and hourly checks run independently of the server, and an unpackaged app skips them', async t => {
  const { update, scenario } = desktop(t, 'linux');
  t.mock.timers.tick(1999);
  assert.equal(scenario.checks, 0);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(update.read().phase.kind, 'ready');
  t.mock.timers.tick(3_600_000);
  await setImmediate();
  assert.equal(scenario.checks, 2);

  await t.test('development', async child => {
    const { update, scenario } = desktop(child, 'linux', { packaged: false });
    assert.equal((await update.check()).phase.kind, 'current');
    assert.equal(scenario.checks, 0);
  });
});

test('a Linux update opens its release page and never downloads an installer', async t => {
  const { update, scenario, updater } = desktop(t, 'linux');
  const state = await update.check();
  assert.equal(state.supportsAutoInstall, false);
  assert.deepEqual(state.phase, {
    kind: 'ready', version: '0.2.1', overdue: false,
    manualDownloadUrl: 'https://github.com/alpacakit/alpacawork/releases/tag/v0.2.1',
  });
  await update.openDownload();
  await update.applyNow();
  assert.equal(update.interceptQuit(), false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(scenario.downloads, 0);
  assert.deepEqual(scenario.opened, [state.phase.manualDownloadUrl]);
  assert.deepEqual(scenario.published.at(-1), state);
});

test('a Mac download remains reversible until quit and honors both switch directions', async t => {
  const { update, scenario, updater, store } = desktop(t, 'darwin');
  assert.equal((await update.check()).phase.kind, 'ready');
  assert.equal(updater.autoInstallOnAppQuit, true);
  assert.equal(scenario.nativeStages, 0);
  update.setAutomatic(false);
  assert.equal(store.read().automatic, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(update.interceptQuit(), false);
  assert.equal(scenario.nativeStages, 0);

  update.setAutomatic(true);
  assert.equal(updater.autoInstallOnAppQuit, true);
  assert.equal(update.interceptQuit(), true);
  await setImmediate();
  assert.equal(scenario.nativeStages, 1);
  assert.equal(scenario.nativeRestarts, 0);
  assert.equal(scenario.quits, 1);
  assert.equal(scenario.windowStore.consume().backgroundRestore, false);
});

test('Windows can enable on-quit installation after the file was downloaded with automatic updates off', async t => {
  const { update, scenario } = desktop(t, 'win32');
  update.setAutomatic(false);
  await update.check();
  assert.equal(update.interceptQuit(), false);
  assert.deepEqual(scenario.installs, []);
  update.setAutomatic(true);
  assert.equal(update.interceptQuit(), true);
  await setImmediate();
  assert.deepEqual(scenario.installs, [{ silent: true, relaunch: false }]);
  assert.equal(scenario.quits, 1);
});

test('a Mac outside Applications skips downloads and Retry rechecks the moved app', async t => {
  const { update, scenario } = desktop(t, 'darwin');
  scenario.installedInApplications = false;
  assert.deepEqual((await update.check()).phase, { kind: 'failed', version: '0.2.1', code: 'not-in-applications' });
  assert.equal(scenario.downloads, 0);
  scenario.installedInApplications = true;
  assert.equal((await update.check()).phase.kind, 'ready');
  assert.equal(scenario.downloads, 1);
});

test('a failed version is skipped by periodic checks until a new version or a manual retry', async t => {
  const { update, scenario, store } = desktop(t, 'win32');
  scenario.downloadError = new Error('Invalid signature');
  assert.equal((await update.check(false)).phase.code, 'signature');
  assert.equal(store.read().suppressedVersion, '0.2.1');
  await update.check(false);
  assert.equal(scenario.downloads, 1);
  assert.equal((await update.check()).phase.code, 'signature');
  assert.equal(scenario.downloads, 2);

  scenario.target = '0.2.2';
  scenario.downloadError = undefined;
  assert.equal((await update.check(false)).phase.version, '0.2.2');
  assert.equal(scenario.downloads, 3);
});

test('a transient check failure ages across checks and a successful response clears it', async t => {
  const { update, scenario, store } = desktop(t, 'win32');
  scenario.checkError = new Error('net::ERR_INTERNET_DISCONNECTED');
  assert.equal((await update.check(false)).phase.code, 'network');
  scenario.now += 172_800_000;
  assert.equal((await update.check(false)).checkOverdue, true);
  assert.equal(store.read().suppressedVersion, null);
  scenario.checkError = undefined;
  scenario.target = null;
  const state = await update.check(false);
  assert.equal(state.checkOverdue, false);
  assert.equal(state.phase.kind, 'current');
});

test('idle and lock restarts wait for a safe response and preserve a background restore', async t => {
  const { update, power, scenario } = desktop(t, 'win32');
  await update.check();
  scenario.idleTime = 300;
  scenario.leaveStatus = 'at-risk';
  t.mock.timers.tick(30_000);
  await setImmediate();
  assert.equal(scenario.installs.length, 0);

  scenario.idleTime = 0;
  scenario.leaveStatus = 'unknown';
  power.emit('lock-screen');
  await setImmediate();
  assert.equal(scenario.installs.length, 0);

  scenario.leaveStatus = 'safe';
  scenario.now += 86_400_000;
  t.mock.timers.tick(30_000);
  await setImmediate();
  assert.equal(scenario.published.at(-1).phase.overdue, true);
  assert.deepEqual(scenario.installs, [{ silent: true, relaunch: true }]);
  assert.equal(scenario.confirmations, 0);
  const saved = scenario.windowStore.consume();
  assert.equal(saved.backgroundRestore, true);
  assert.equal(scenario.windowStore.consume().backgroundRestore, false);
});

test('an option change or resumed activity during the safety check cancels automatic restart', async t => {
  const { update, power, scenario } = desktop(t, 'win32');
  await update.check();
  const safety = Promise.withResolvers();
  scenario.leaveStatus = safety.promise;
  power.emit('lock-screen');
  power.emit('unlock-screen');
  safety.resolve('safe');
  await setImmediate();
  assert.equal(scenario.installs.length, 0);

  power.emit('lock-screen');
  update.setAutomatic(false);
  await setImmediate();
  assert.equal(scenario.installs.length, 0);
});

test('manual restart works with automatic updates off and asks once before staging a Mac update', async t => {
  const { update, scenario } = desktop(t, 'darwin');
  await update.check();
  update.setAutomatic(false);
  scenario.allowLeave = false;
  await update.applyNow();
  assert.equal(scenario.confirmations, 1);
  assert.equal(scenario.nativeStages, 0);
  scenario.allowLeave = true;
  await update.applyNow();
  assert.equal(scenario.confirmations, 2);
  assert.equal(scenario.nativeStages, 1);
  assert.equal(scenario.nativeRestarts, 1);
  assert.equal(scenario.windowStore.consume().backgroundRestore, false);
});

test('a manual Windows restart relaunches with the installer visible', async t => {
  const { update, scenario } = desktop(t, 'win32');
  await update.check();
  await update.applyNow();
  assert.deepEqual(scenario.installs, [{ silent: false, relaunch: true }]);
});

test('a native staging failure leaves the app running and clears the pending background restore', async t => {
  const { update, power, scenario, store } = desktop(t, 'darwin');
  await update.check();
  scenario.stageError = new Error('Invalid signature');
  power.emit('lock-screen');
  await setImmediate();
  assert.equal(scenario.nativeRestarts, 0);
  assert.equal(scenario.quits, 0);
  assert.equal(scenario.windowStore.consume().backgroundRestore, false);
  assert.equal(update.read().phase.code, 'signature');
  assert.equal(store.read().suppressedVersion, '0.2.1');
});

test('a Mac that cannot relaunch still quits after staging and disarms background restoration', async t => {
  const { update, power, scenario } = desktop(t, 'darwin');
  await update.check();
  scenario.restartError = new Error('Could not relaunch');
  power.emit('lock-screen');
  await setImmediate();
  assert.equal(scenario.quits, 1);
  assert.equal(update.interceptQuit(), false);
  assert.equal(scenario.windowStore.consume().backgroundRestore, false);
});
