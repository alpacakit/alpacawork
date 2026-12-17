import {
  canAutoRestart, canConsiderAutoRestart, canInstallUpdate, checkOverdue, classifyUpdateError,
  isPermanentFailure, isSuppressed, manualDownloadUrl, readyOverdue, supportsAutoInstall,
} from './update-policy.js';

const startupDelay = 2000;
const checkInterval = 60 * 60 * 1000;
const idleInterval = 30 * 1000;

// MacUpdater already points the native updater at its verified ZIP over loopback.
// Start Squirrel only after committing to quit, because staging cannot be undone.
function stageMacUpdate(nativeUpdater) {
  return new Promise((resolve, reject) => {
    function settle(error) {
      nativeUpdater.removeListener('update-downloaded', downloaded);
      nativeUpdater.removeListener('update-not-available', unavailable);
      nativeUpdater.removeListener('error', settle);
      if (error) reject(error);
      else resolve();
    }
    const downloaded = () => settle();
    const unavailable = () => settle(new Error('The cached macOS update is unavailable'));
    nativeUpdater.once('update-downloaded', downloaded);
    nativeUpdater.once('update-not-available', unavailable);
    nativeUpdater.once('error', settle);
    try {
      nativeUpdater.checkForUpdates();
    } catch (error) {
      settle(error);
    }
  });
}

function installWindowsUpdate(updater, mode) {
  const isSilent = mode !== 'restart';
  const isForceRunAfter = mode !== 'quit';
  let failure;
  const capture = error => { failure = error; };
  updater.on('error', capture);
  try {
    // BaseUpdater.install reports failure synchronously and lets us select whether to relaunch.
    if (!updater.install(isSilent, isForceRunAfter)) {
      throw failure ?? new Error('Could not start the desktop update installer');
    }
  } finally {
    updater.removeListener('error', capture);
  }
}

export function createDesktopUpdates({
  app, platform, updater, nativeUpdater, powerMonitor, store, restartContext,
  readSafety, confirmLeave, saveWindow, openExternal, publish, fault, now = Date.now,
}) {
  const version = app.getVersion();
  const canInstall = supportsAutoInstall(platform);
  const mac = platform === 'darwin';
  let phase = { kind: 'current' };
  let checking;
  let checkingSafety = false;
  let applying = false;
  let quitCommitted = false;
  let locked = false;
  let lastPublished;

  function read() {
    const { automatic, downloadedAt, unreachableSince } = store.read();
    return {
      version,
      automatic,
      supportsAutoInstall: canInstall,
      checkOverdue: checkOverdue(unreachableSince, now()),
      phase: phase.kind === 'ready'
        ? { ...phase, overdue: phase.manualDownloadUrl === null && readyOverdue(downloadedAt, now()) }
        : phase,
    };
  }

  function downloaded() {
    return phase.kind === 'ready' && phase.manualDownloadUrl === null;
  }

  function notify() {
    if (updater) updater.autoInstallOnAppQuit = Boolean(store.read().automatic && canInstall && downloaded());
    const state = read();
    const key = JSON.stringify(state);
    if (lastPublished !== key) {
      lastPublished = key;
      publish(state);
    }
    return state;
  }

  function fail(code, target, previous = { kind: 'current' }) {
    if (target !== null && isPermanentFailure(code)) {
      try {
        const discarded = store.read().downloadedVersion === target
          ? { downloadedAt: null, downloadedVersion: null } : {};
        store.update({ suppressedVersion: target, ...discarded });
      } catch (error) {
        fault(error);
      }
    }
    // A failed feed check does not invalidate an already verified update.
    phase = code === 'network' && (previous.kind === 'ready' ||
      (previous.kind === 'failed' && isPermanentFailure(previous.code)))
      ? previous : { kind: 'failed', version: target, code };
  }

  async function checkForUpdates(manual) {
    const previous = phase;
    let target = null;
    if (previous.kind !== 'ready' && (manual || previous.kind !== 'failed')) {
      phase = { kind: 'checking' };
      notify();
    }
    try {
      if (manual) store.update({ suppressedVersion: null });
      let result;
      try {
        result = await updater.checkForUpdates();
      } catch (error) {
        if (applying) return read();
        if (classifyUpdateError(error) === 'network') {
          store.update({ unreachableSince: store.read().unreachableSince ?? new Date(now()).toISOString() });
        }
        throw error;
      }
      if (applying) return read();
      store.update({ unreachableSince: null });
      target = result?.isUpdateAvailable ? result.updateInfo.version : null;
      if (target === null) {
        store.update({ downloadedAt: null, downloadedVersion: null });
        phase = { kind: 'current' };
      } else if (isSuppressed(store.read(), target)) {
        const code = previous.kind === 'failed' && previous.version === target ? previous.code
          : mac && !app.isInApplicationsFolder() ? 'not-in-applications' : 'other';
        fail(code, target);
      } else if (mac && !app.isInApplicationsFolder()) {
        fail('not-in-applications', target);
      } else if (!canInstall) {
        phase = { kind: 'ready', version: target, manualDownloadUrl: manualDownloadUrl(target) };
      } else if (previous.kind === 'ready' && previous.version === target) {
        phase = previous;
      } else {
        phase = { kind: 'downloading', version: target };
        // Enabling autoInstallOnAppQuit before downloadUpdate resolves would
        // let Squirrel stage the ZIP immediately.
        notify();
        await updater.downloadUpdate(result.cancellationToken);
        const { downloadedVersion, downloadedAt } = store.read();
        store.update({
          downloadedVersion: target,
          downloadedAt: downloadedVersion === target ? downloadedAt : new Date(now()).toISOString(),
        });
        phase = { kind: 'ready', version: target, manualDownloadUrl: null };
      }
    } catch (error) {
      fault(error);
      if (applying) return read();
      fail(classifyUpdateError(error), target, target === null ? previous : undefined);
    }
    return notify();
  }

  function check(manual = true) {
    if (!updater || applying) return Promise.resolve(read());
    checking ??= Promise.resolve().then(() => checkForUpdates(manual)).finally(() => { checking = undefined; });
    return checking;
  }

  function setAutomatic(enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('Expected an automatic update setting');
    if (applying && enabled !== store.read().automatic) throw new Error('The update is being installed');
    store.update({ automatic: enabled });
    return notify();
  }

  function context() {
    return {
      ...restartContext(),
      locked,
      idleTime: powerMonitor.getSystemIdleTime(),
    };
  }

  async function install(mode) {
    const target = phase.version;
    applying = true;
    let rollbackWindow;
    function installFailed(error) {
      nativeUpdater?.removeListener('error', installFailed);
      fault(error);
      try { rollbackWindow?.(); } catch (storageError) { fault(storageError); }
      if (quitCommitted) {
        // Squirrel already staged the update. Finish quitting even if relaunch failed.
        app.quit();
        return;
      }
      applying = false;
      fail(classifyUpdateError(error), target);
      notify();
      if (mode === 'quit') app.quit();
    }

    try {
      // Let Electron finish cancelling the original before-quit event.
      if (mode === 'quit') await Promise.resolve();
      rollbackWindow = saveWindow(mode === 'background');
      if (mac) await stageMacUpdate(nativeUpdater);
      else installWindowsUpdate(updater, mode);
      quitCommitted = true;
      if (mac && mode !== 'quit') {
        nativeUpdater.once('error', installFailed);
        nativeUpdater.quitAndInstall();
      } else {
        app.quit();
      }
    } catch (error) {
      installFailed(error);
    }
  }

  async function applyNow() {
    const target = phase;
    if (applying || !canInstallUpdate(read(), restartContext())) return;
    await confirmLeave(() => {
      if (!applying && phase === target && canInstallUpdate(read(), restartContext())) {
        return install('restart');
      }
    });
  }

  async function restartWhenIdle() {
    notify();
    const target = phase;
    if (checkingSafety || applying || !canConsiderAutoRestart(read(), context())) return;
    checkingSafety = true;
    try {
      const leaveStatus = await readSafety();
      if (!applying && phase === target && canAutoRestart(read(), { ...context(), leaveStatus })) {
        await install('background');
      }
    } finally {
      checkingSafety = false;
    }
  }

  // A normal Windows quit can install a cached file and exit without relaunching.
  // A normal Mac quit must first let Squirrel validate and stage the cached ZIP.
  function interceptQuit() {
    if (quitCommitted) return false;
    if (applying) return true;
    const state = read();
    if (!updater || !state.automatic || !canInstallUpdate(state, restartContext())) return false;
    void install('quit');
    return true;
  }

  function openDownload() {
    if (phase.kind === 'ready' && phase.manualDownloadUrl) return openExternal(phase.manualDownloadUrl);
  }

  function start() {
    if (!updater) return () => {};
    // The operations' promises own failure handling. The vendor also emits their errors.
    updater.on('error', () => {});
    updater.autoDownload = false;
    notify();
    const checkQuietly = () => { check(false).catch(fault); };
    const restart = () => { restartWhenIdle().catch(fault); };
    const lock = () => { locked = true; restart(); };
    const unlock = () => { locked = false; };
    const startup = setTimeout(checkQuietly, startupDelay);
    const periodic = setInterval(checkQuietly, checkInterval);
    const idle = setInterval(restart, idleInterval);
    powerMonitor.on('lock-screen', lock);
    powerMonitor.on('unlock-screen', unlock);
    return () => {
      clearTimeout(startup);
      clearInterval(periodic);
      clearInterval(idle);
      powerMonitor.removeListener('lock-screen', lock);
      powerMonitor.removeListener('unlock-screen', unlock);
    };
  }

  return { read, setAutomatic, check, applyNow, openDownload, start, interceptQuit, quitCommitted: () => quitCommitted };
}
