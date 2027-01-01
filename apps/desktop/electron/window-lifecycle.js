export function createWindowLifecycle(isQuittingForUpdate = () => false) {
  const appLifetime = new AbortController();
  const windows = new WeakMap();
  const workspaceWindows = new Set();
  let installer;

  function quit() {
    if (appLifetime.signal.aborted) return;
    appLifetime.abort();
    // A remote renderer may be stuck in beforeunload. End its window without waiting for it.
    for (const window of workspaceWindows) window.destroy();
  }

  function watch(window, closeWorkspace) {
    const lifetime = new AbortController();
    windows.set(window, AbortSignal.any([appLifetime.signal, lifetime.signal]));
    if (closeWorkspace) workspaceWindows.add(window);
    window.once('closed', () => {
      workspaceWindows.delete(window);
      lifetime.abort();
    });
    window.on('session-end', quit);
    window.on('close', event => {
      // The updater may close windows before Electron emits before-quit.
      if (appLifetime.signal.aborted || isQuittingForUpdate()) return;
      if (installer) {
        // Treat closing during setup as Cancel, so the choices remain available after it stops.
        event.preventDefault();
        installer.abort();
      } else if (closeWorkspace) {
        event.preventDefault();
        closeWorkspace();
      }
    });
    // The app confirms leaving a workspace. A page's unload veto cannot override that decision.
    if (closeWorkspace) window.webContents.on('will-prevent-unload', event => event.preventDefault());
  }

  function signalFor(window) {
    return windows.get(window) ?? appLifetime.signal;
  }

  /** Setup, or uninstall, from `window`: a window closed meanwhile asks `run` to stop, and stays until it has. */
  async function install(window, run) {
    const controller = new AbortController();
    installer = controller;
    try {
      return await run(AbortSignal.any([signalFor(window), controller.signal]));
    } finally {
      installer = undefined;
    }
  }

  return { watch, signalFor, quit, install, isInstalling: () => !!installer, cancelInstall: () => installer?.abort() };
}
