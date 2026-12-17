import { contextBridge, ipcRenderer } from 'electron';
import { desktopWorkspaceChannels as channels } from '@alpacawork/contract/desktop-workspace';

import { createUpdatesBridge } from './update-bridge.js';

if (process.isMainFrame && ['http:', 'https:'].includes(location.protocol)) {
  let leaveCheck;
  /** @type {import('@alpacawork/contract/desktop-workspace').DesktopWorkspaceBridge} */
  const bridge = {
    openConnectionSettings: () => ipcRenderer.invoke(channels.openSettings),
    updates: createUpdatesBridge(ipcRenderer, channels),
    registerLeaveCheck(check) {
      leaveCheck = check;
      return () => { if (leaveCheck === check) leaveCheck = undefined; };
    },
  };
  contextBridge.exposeInMainWorld('alpacaworkDesktop', bridge);
  ipcRenderer.on(channels.readLeaveRisk, ({ ports: [port] }, action) => {
    try {
      port.postMessage(leaveCheck?.(action));
    } catch {
      port.postMessage(undefined);
    } finally {
      port.close();
    }
  });

  function publishAppearance() {
    const root = document.documentElement;
    if (!root) return;
    ipcRenderer.send(channels.appearance, {
      theme: root.dataset.themeChoice,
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
  ipcRenderer.on(channels.readAppearance, publishAppearance);

  // Let the web composer handle attachments without navigating to dropped files.
  for (const type of ['dragenter', 'dragover', 'drop']) {
    window.addEventListener(type, event => {
      const types = event.dataTransfer?.types;
      if (types?.includes('Files') || types?.includes('text/uri-list')) event.preventDefault();
    });
  }
}
