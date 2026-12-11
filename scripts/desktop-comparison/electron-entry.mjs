import { app } from 'electron';

const profile = process.env.ALPACA_COMPARISON_PROFILE;
app.setPath('userData', profile);
app.setPath('sessionData', profile);

if (process.env.ALPACA_COMPARISON_SMOKE === '1') {
  app.on('browser-window-created', (_event, window) => {
    const contents = window.webContents;
    console.log('Electron window created:', window.getContentSize());
    contents.on('preload-error', (_event, path, error) => console.error('Electron preload failed:', path, error));
    contents.on('console-message', ({ level, message }) => {
      if (level === 'error') console.error('Electron page:', message);
    });
    contents.on('did-start-navigation', ({ url, isMainFrame }) => {
      if (isMainFrame) console.log('Electron starting navigation:', url);
    });
    contents.on('did-navigate', (_event, url) => console.log('Electron navigated:', url));
    contents.on('did-fail-load', (_event, code, description, url, mainFrame) => {
      if (mainFrame) console.error('Electron navigation failed:', code, description, url);
    });
    contents.on('render-process-gone', (_event, details) => console.error('Electron renderer exited:', details));
    contents.on('did-finish-load', () => {
      const url = contents.getURL();
      console.log('Electron loaded:', url);
      if (!url.startsWith('alpacawork://onboarding/waiting.html')) return;
      contents.executeJavaScript(
        '({bridge: typeof window.alpacaworkOnboarding, title: document.querySelector("#starting-title")?.textContent.trim()})',
      ).then(details => console.log('Electron waiting page:', details)).catch(console.error);
    });
  });
}
await import('./electron/main.js');
