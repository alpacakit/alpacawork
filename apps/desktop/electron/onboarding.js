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
  const connecting = () => ({
    updates: createUpdatesBridge(ipcRenderer, onboardingChannels),
    checkConnection: () => ipcRenderer.invoke(onboardingChannels.checkConnection),
  });
  const openInstallLog = () => ipcRenderer.invoke(onboardingChannels.openLog);
  const pages = {
    '/waiting.html': () => ({
      ...connecting(),
      openConnectionSettings: options => ipcRenderer.invoke(onboardingChannels.openSettings, options),
      onCheckRequested: listener => { listen(onboardingChannels.checkRequested, listener); },
    }),
    '/uninstall.html': () => ({
      openInstallLog,
      uninstall: options => ipcRenderer.invoke(onboardingChannels.uninstall, options),
      closeUninstall: () => ipcRenderer.invoke(onboardingChannels.closeUninstall),
      openDataFolder: () => ipcRenderer.invoke(onboardingChannels.openDataFolder),
      openUninstallGuide: () => ipcRenderer.invoke(onboardingChannels.openUninstallGuide),
    }),
    '/index.html': () => ({
      ...connecting(),
      openInstallLog,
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
      connectServerUrl: address => ipcRenderer.invoke(onboardingChannels.connect, address),
      closeSettings: () => ipcRenderer.invoke(onboardingChannels.closeSettings),
      onLocalServerConnected: listener => { listen(onboardingChannels.localConnected, listener); },
    }),
  };
  contextBridge.exposeInMainWorld('alpacaworkOnboarding', pages[location.pathname]?.());
}
