const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && ['http:', 'https:'].includes(location.protocol)) {
  // These two actions are available in the native menu, too. The page can only
  // ask to show the settings window or ask to reload itself.
  contextBridge.exposeInMainWorld('alpacaworkDesktop', {
    openConnectionSettings: locale => ipcRenderer.invoke('workspace:open-settings', {
      locale,
      dark: document.documentElement.dataset.theme === 'dark',
    }),
    requestReload: () => { ipcRenderer.invoke('workspace:reload').catch(console.error); },
  });

  // Let the web composer handle attachments. A file dropped elsewhere must
  // not replace the workspace document.
  for (const type of ['dragenter', 'dragover', 'drop']) {
    window.addEventListener(type, event => {
      const types = event.dataTransfer?.types;
      if (types?.includes('Files') || types?.includes('text/uri-list')) event.preventDefault();
    });
  }
}
