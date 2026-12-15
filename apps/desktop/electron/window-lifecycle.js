export function createWindowLifecycle(stopRecovery) {
  const appLifetime = new AbortController();
  const windows = new WeakMap();
  let installer;

  function quit() {
    if (appLifetime.signal.aborted) return;
    appLifetime.abort();
    stopRecovery();
  }

  function watch(window) {
    const lifetime = new AbortController();
    windows.set(window, AbortSignal.any([appLifetime.signal, lifetime.signal]));
    window.once('closed', () => lifetime.abort());
    window.on('session-end', quit);
    window.on('close', event => {
      if (appLifetime.signal.aborted || !installer) return;
      event.preventDefault();
      installer.abort();
    });
    window.webContents.on('will-prevent-unload', event => {
      if (appLifetime.signal.aborted) event.preventDefault();
    });
  }

  function signalFor(window) {
    return windows.get(window) ?? appLifetime.signal;
  }

  async function install(window, run) {
    const controller = new AbortController();
    installer = controller;
    try {
      return await run(AbortSignal.any([signalFor(window), controller.signal]));
    } finally {
      installer = undefined;
    }
  }

  return { watch, signalFor, quit, install, cancelInstall: () => installer?.abort() };
}
