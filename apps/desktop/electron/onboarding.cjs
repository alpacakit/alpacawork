const { contextBridge, ipcRenderer } = require('electron');

function listen(channel, listener) {
  const handle = (_event, value) => listener(value);
  ipcRenderer.on(channel, handle);
  return () => ipcRenderer.removeListener(channel, handle);
}

if (process.isMainFrame && location.protocol === 'alpacawork:' && location.hostname === 'onboarding') {
  const waiting = location.pathname === '/waiting.html';
  contextBridge.exposeInMainWorld('alpacaworkOnboarding', waiting ? {
    tryServerConnection: () => ipcRenderer.invoke('onboarding:try-server'),
    localServerStatus: () => ipcRenderer.invoke('onboarding:local-status'),
    openConnectionSettings: options => ipcRenderer.invoke('onboarding:open-settings', options),
    onRetryConnection: listener => { listen('onboarding:retry', listener); },
  } : {
    async installLocal(language, progress) {
      const stop = listen('onboarding:install-progress', progress);
      try {
        return await ipcRenderer.invoke('onboarding:install', language);
      } finally {
        stop();
      }
    },
    cancelInstall: () => ipcRenderer.invoke('onboarding:cancel-install'),
    openInstallLog: () => ipcRenderer.invoke('onboarding:open-log'),
    connectServerUrl: address => ipcRenderer.invoke('onboarding:connect', address),
    readServerUrl: () => ipcRenderer.invoke('onboarding:read-server'),
    closeSettings: () => ipcRenderer.invoke('onboarding:close-settings'),
    onLocalServerConnected: listener => { listen('onboarding:local-connected', listener); },
  });
}
