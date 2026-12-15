const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && ['http:', 'https:'].includes(location.protocol)) {
  contextBridge.exposeInMainWorld('alpacaworkDesktop', {
    openConnectionSettings: () => ipcRenderer.invoke('workspace:open-settings'),
  });

  function publishAppearance() {
    const root = document.documentElement;
    if (!root) return;
    ipcRenderer.send('workspace:appearance', {
      theme: root.dataset.themeChoice,
      dark: root.dataset.theme === 'dark',
      locale: root.lang,
      color: document.querySelector('meta[name="theme-color"]')?.content,
    });
  }
  window.addEventListener('DOMContentLoaded', () => {
    const observer = new MutationObserver(publishAppearance);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang', 'data-theme', 'data-theme-choice'] });
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      observer.observe(meta, { attributes: true, attributeFilter: ['content'] });
    }
    publishAppearance();
  });
  window.addEventListener('pageshow', publishAppearance);
  ipcRenderer.on('workspace:read-appearance', publishAppearance);

  // Let the web composer handle attachments without navigating to dropped files.
  for (const type of ['dragenter', 'dragover', 'drop']) {
    window.addEventListener(type, event => {
      const types = event.dataTransfer?.types;
      if (types?.includes('Files') || types?.includes('text/uri-list')) event.preventDefault();
    });
  }
}
