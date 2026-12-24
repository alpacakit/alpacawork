import { contextBridge, ipcRenderer, webFrame } from 'electron';
import { onboardingChannels } from './onboarding-channels.js';
import { drawTitlebar } from './titlebar.js';
import { createUpdatesBridge } from './update-bridge.js';

function listen(channel, listener) {
  const handle = (_event, value) => listener(value);
  ipcRenderer.on(channel, handle);
  return () => ipcRenderer.removeListener(channel, handle);
}

if (process.isMainFrame && location.protocol === 'alpacawork:' && location.hostname === 'onboarding') {
  drawTitlebar(process.platform, webFrame);
  const waiting = location.pathname === '/waiting.html';
  const updates = createUpdatesBridge(ipcRenderer, onboardingChannels);
  contextBridge.exposeInMainWorld('alpacaworkOnboarding', waiting ? {
    updates,
    checkConnection: () => ipcRenderer.invoke(onboardingChannels.checkConnection),
    openConnectionSettings: firstRun => ipcRenderer.invoke(onboardingChannels.openSettings, firstRun),
    onAppearanceChanged: listener => { listen(onboardingChannels.appearanceChanged, listener); },
    onCheckRequested: listener => { listen(onboardingChannels.checkRequested, listener); },
  } : {
    updates,
    saveAppearance: (key, value) => ipcRenderer.invoke(onboardingChannels.saveAppearance, key, value),
    openServerGuide: () => ipcRenderer.invoke(onboardingChannels.openServerGuide),
    async installLocal(language, progress) {
      const stop = listen(onboardingChannels.installProgress, progress);
      try {
        return await ipcRenderer.invoke(onboardingChannels.install, language);
      } finally {
        stop();
      }
    },
    cancelInstall: () => ipcRenderer.invoke(onboardingChannels.cancelInstall),
    openInstallLog: () => ipcRenderer.invoke(onboardingChannels.openLog),
    connectServerUrl: address => ipcRenderer.invoke(onboardingChannels.connect, address),
    readServerUrl: () => ipcRenderer.invoke(onboardingChannels.readServer),
    closeSettings: () => ipcRenderer.invoke(onboardingChannels.closeSettings),
    onLocalServerConnected: listener => { listen(onboardingChannels.localConnected, listener); },
  });
}
